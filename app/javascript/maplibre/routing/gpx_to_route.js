import { along } from "@turf/along"
import { lineString } from "@turf/helpers"
import { length } from "@turf/length"
import { simplify } from "@turf/simplify"
import { sendMessage } from 'channels/map_channel'
import * as functions from 'helpers/functions'
import { status } from 'helpers/status'
import { showFeatureDetails } from 'maplibre/feature/details'
import { upsert } from 'maplibre/layers/layers'
import { orsProfiles, snapAndRoute } from 'maplibre/routing/openrouteservice'
import { defaults, routeColor } from 'maplibre/styles/defaults'
import { addUndoState } from 'maplibre/undo'

// Convert imported GPX track (plain LineString) to routed track with route metadata.
// Creates a new feature alongside the original so user can compare.

/**
 * Extract waypoints from a coordinate array using RDP simplification with adaptive tolerance.
 * Ensures max distance gap between waypoints by inserting intermediate points if needed.
 *
 * @param {Array<Array<number>>} coordinates - Array of [lng, lat] or [lng, lat, elevation] coordinates
 * @param {number} targetCount - Target number of waypoints (default: 35, max: 50 for ORS limit)
 * @returns {Array<Array<number>>} - Simplified waypoint array (elevation removed)
 */
function extractWaypoints(coordinates, targetCount = 35) {
  if (coordinates.length <= targetCount) {
    return functions.removeElevation(coordinates)
  }

  // Remove elevation for simplification (turf uses 2D coordinates)
  const coords2D = functions.removeElevation(coordinates)
  const line = lineString(coords2D)

  // Adaptive tolerance: start with a value that should yield ~targetCount points
  // Use binary search to find the right tolerance
  let minTolerance = 0.00001
  let maxTolerance = 0.1
  let tolerance = 0.001
  let simplified = coords2D
  let attempts = 0
  const maxAttempts = 10

  while (attempts < maxAttempts) {
    simplified = simplify(line, { tolerance, highQuality: true }).geometry.coordinates

    if (simplified.length >= targetCount - 5 && simplified.length <= targetCount + 10) {
      // Good enough
      break
    } else if (simplified.length > targetCount + 10) {
      // Too many points, increase tolerance
      minTolerance = tolerance
      tolerance = (tolerance + maxTolerance) / 2
    } else {
      // Too few points, decrease tolerance
      maxTolerance = tolerance
      tolerance = (minTolerance + tolerance) / 2
    }
    attempts++
  }

  console.log(`RDP simplification: ${coordinates.length} -> ${simplified.length} points (tolerance: ${tolerance})`)

  // Enforce max gap: insert intermediate points if consecutive waypoints are too far apart
  const maxGapKm = 10 // Maximum 10km between waypoints
  const waypointsWithGapFill = []

  for (let i = 0; i < simplified.length - 1; i++) {
    waypointsWithGapFill.push(simplified[i])

    const segmentLine = lineString([simplified[i], simplified[i + 1]])
    const segmentLength = length(segmentLine)

    if (segmentLength > maxGapKm) {
      // Insert intermediate points
      const numIntermediatePoints = Math.floor(segmentLength / maxGapKm)
      for (let j = 1; j <= numIntermediatePoints; j++) {
        const distance = (segmentLength / (numIntermediatePoints + 1)) * j
        const intermediatePoint = along(segmentLine, distance).geometry.coordinates
        waypointsWithGapFill.push(intermediatePoint)
      }
    }
  }
  waypointsWithGapFill.push(simplified[simplified.length - 1])

  console.log(`Gap enforcement: ${simplified.length} -> ${waypointsWithGapFill.length} waypoints`)

  return waypointsWithGapFill
}

/**
 * Convert a GPX track (non-routed LineString) to a routed track.
 * Creates a new feature alongside the original.
 *
 * @param {Object} originalFeature - The imported GPX track feature
 * @param {string} profile - Routing profile: 'car', 'bike', or 'foot'
 */
export async function convertToRoute(originalFeature, profile) {
  if (originalFeature.geometry.type !== 'LineString') {
    status(window.__('Only LineString tracks can be converted to routes'), 'error')
    return
  }

  if (originalFeature.properties.route?.provider) {
    status(window.__('This track is already a routed track'), 'error')
    return
  }

  status(window.__('Converting track to %{profile} route...').replace('%{profile}', profile))

  try {
    const segments = splitWaypoints(extractWaypoints(originalFeature.geometry.coordinates, 35))
    const orsProfile = orsProfiles[profile]?.profile || profile
    const coordinates = []
    const waypoints = []
    let extras = null
    let duration = 0

    for (const [index, segment] of segments.entries()) {
      if (segments.length > 1) {
        status(window.__('Routing segment %{index}/%{total}...')
          .replace('%{index}', index + 1).replace('%{total}', segments.length))
      }
      // Rate limiting: wait 1 second between segments
      if (index > 0) { await functions.sleep(1000) }

      // Weightings (green, quiet) are left out, because they trigger the 150km route length limit of ORS
      const route = await snapAndRoute(segment, orsProfile)
      duration += route.duration

      if (index === 0) {
        extras = route.extras
      } else {
        // The first point repeats the last one of the previous segment
        const offset = coordinates.length - 1
        coordinates.pop()
        waypoints.pop()
        for (const [key, extra] of Object.entries(route.extras || {})) {
          extras?.[key]?.values?.push(
            ...(extra.values || []).map(([start, end, value]) => [start + offset, end + offset, value]))
        }
      }
      coordinates.push(...route.coordinates)
      waypoints.push(...route.waypoints)
    }

    const newFeature = {
      type: 'Feature',
      id: functions.featureId(),
      geometry: { type: 'LineString', coordinates },
      properties: {
        ...originalFeature.properties,
        // Route-specific styling
        'stroke': routeColor(profile),
        'stroke-opacity': 0.65,
        'stroke-width': defaults.routeWidth,
        'stroke-dasharray': true,
        'show-km-markers': true,
        'fill-extrusion-height': 8,
        'fill-extrusion-base': 3,
        'fill-extrusion-width': 1.5,
        route: { provider: 'ors', profile, waypoints, extras, duration: Math.round(duration) }
      }
    }

    // Preserve title/description from original if present
    if (originalFeature.properties?.title) {
      newFeature.properties.title = originalFeature.properties.title + ' (routed)'
    }

    // Add to map and persist
    addUndoState('Route created from GPX', newFeature)
    upsert(newFeature)
    sendMessage('new_feature', newFeature)

    const routedLength = length(lineString(functions.removeElevation(coordinates)))
    status(window.__('Route created successfully (%{length}km, %{count} waypoints)')
      .replace('%{length}', routedLength.toFixed(1)).replace('%{count}', waypoints.length))

    // Show the new routed feature details
    showFeatureDetails(newFeature)
  } catch (err) {
    console.error('Error converting track to route:', err)
    status(window.__('Error converting track: %{message}').replace('%{message}', err.message || err), 'error')
  }
}

// ORS takes about 50 waypoints per request. The segments overlap by one point.
function splitWaypoints (waypoints) {
  const SEGMENT_SIZE = 50
  const segments = []
  for (let i = 0; i < waypoints.length - 1; i += SEGMENT_SIZE - 1) {
    segments.push(waypoints.slice(i, i + SEGMENT_SIZE))
  }
  return segments
}
