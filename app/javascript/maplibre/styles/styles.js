import { symbolUrl } from 'helpers/functions'
import { withLevelFilter } from 'maplibre/controls/levels'
import { addLayer, map, removeStyleLayers } from 'maplibre/map'
import { SHAPE_EDGE, haloImage, haloPad, inlineIconImage, labelImage, markerImage, shapeCanvasSize } from 'maplibre/styles/circle_image'
import { defaults, glyphShift, namedMarkerSizes } from 'maplibre/styles/defaults'
import { patternImage } from 'maplibre/styles/pattern_image'

// Copies of the point layers, which sortLayers() puts above all other points and labels, and below
// 'text-layer-front' with the label of the point. They hold every point, but only the hovered or
// selected one is visible, through feature-state in its opacity. A copy filtered to that point would place a new symbol on each hover, and MapLibre fades
// a new symbol in. The point stays in its own layer below, so the original order comes back.
// A halo shows only in front, so its own layer is not on the map: two rings at the hover opacity
// would look darker than the ring of a line or a polygon.
const frontStyleNames = ['points-layer-halo', 'points-layer', 'shapes-layer-halo', 'shapes-layer-halo-hover',
  'shapes-layer', 'symbols-layer-halo', 'symbols-layer-halo-hover', 'symbols-layer'].map(id => `${id}-front`)

export const viewStyleNames = [
  'polygon-layer',
  'polygon-layer-pattern', // the pattern draws on the fill color, so it goes above the fill
  'polygon-layer-outline',
  'polygon-layer-halo',
  'line-layer-outline', // casing beside the line, drawn below it
  'line-layer-halo',
  'line-layer',
  'line-label-symbol',
  'line-labels',
  'points-layer-halo-flat',
  'points-layer-flat',
  'points-layer',
  'shapes-layer-halo-flat',
  'shapes-layer-halo-hover-flat',
  'shapes-layer-flat',
  'shapes-layer',
  'symbols-layer-halo-flat',
  'symbols-layer-halo-hover-flat',
  'symbols-layer-flat',
  'symbols-layer',
  'text-layer-flat',
  'text-layer',
  'text-layer-front',
  'text-layer-title-front',
  ...frontStyleNames,
  'polygon-layer-extruded-shadow',
  'polygon-layer-extrusion'
]

export function initializeViewStyles (sourceName, heatmap=false, styleNames=viewStyleNames) {
  // console.log('Initializing view styles for source ' + sourceName)
  removeStyleLayers(sourceName)
  const styleDefs = styles()
  styleNames.forEach(styleName => {
    const style = styleDefs[styleName]
    addLayer(setSource({ ...style, filter: withLevelFilter(style.filter) }, sourceName))
  })
  if (heatmap) {
    const heatmapStyle = styleDefs['heatmap-layer']
    addLayer(setSource({ ...heatmapStyle, filter: withLevelFilter(heatmapStyle.filter) }, sourceName))
  }
  // console.log('View styles added for source ' + sourceName)
}

// A layer runs initialize() again on each show and reconnect. MapLibre keeps a delegated
// listener after its style layers are gone, so a second map.on would zoom twice per click.
const clusterClickSources = new WeakMap()

export function initializeClusterStyles(sourceName, icon, color=null) {
  clusterStyles(icon, color).forEach(style => {
    addLayer(setSource({ ...style, filter: withLevelFilter(style.filter) }, sourceName))
  })

  if (!clusterClickSources.has(map)) { clusterClickSources.set(map, new Set()) }
  const registered = clusterClickSources.get(map)
  if (registered.has(sourceName)) { return }
  registered.add(sourceName)

  // zoom into cluster on click
  map.on('click', ['cluster_circles_' + sourceName, 'cluster_labels_' + sourceName], async function (e) {
    if (!e.features?.length || window.gon.map_mode === 'static') { return }
    const center = e.features[0].geometry.coordinates
    const clusterId = e.features[0].properties.cluster_id
    const zoom = await map.getSource(sourceName).getClusterExpansionZoom(clusterId)
    map.easeTo({ center: center, zoom: zoom })
  })
}

// loading images from 'marker-image-url' attributes
// avoid loading the same image by each web worker
const imageState = {} // 'loading' | 'loaded' | 'error'

// Clear image state when navigating to a new map
export function clearImageState() {
  Object.keys(imageState).forEach(key => delete imageState[key])
}

export async function loadImage (id) {
  // A shaped marker carries its style in the name of its image, and the image is drawn here
  // on demand (see shapeImage below). The branch stays synchronous, so that the getImage
  // re-check of MapLibre finds the image at once. imageState does not apply: a prune can
  // drop the image, and then MapLibre asks for it again.
  if (id.startsWith('shape-')) {
    const [ shape, color, border, symbol, size, selected, labelColor, shadow, shadowWidth, labelSize, weight,
      ...text ] = id.slice('shape-'.length).split('|')
    const label = text.length ? {
      text: text.join('|'),
      color: labelColor,
      shadow,
      shadowWidth: Number(shadowWidth),
      // same as staticLabelSize()
      size: Number(labelSize) || Math.max(defaults.labelSize, defaults.labelSize + 0.25 * (Number(size) - 20)),
      bold: weight === 'bold'
    } : null
    markerImage(id, { shape, color, border, symbol, size: shapeCanvasSize(Number(size)), halo: Number(selected), label })
    return
  }

  // the tile of a polygon pattern, drawn on demand as well (see pattern_image.js)
  if (id.startsWith('pattern-')) {
    patternImage(id)
    return
  }

  if (id.startsWith('inline-icon|')) {
    inlineIconImage(id)
    return
  }

  if (id.startsWith('label-')) {
    labelImage(id)
    return
  }

  if (id.startsWith('halo|')) {
    haloImage(id)
    return
  }

  // Skip if already loading, loaded, or failed
  if (imageState[id]) {
    // console.log(`Skipped loading image '${id}'`, imageState[id])
    return
  }

  const imageUrl = id

  if (imageUrl.startsWith('http') || imageUrl.startsWith('/')) {
    try {
      imageState[id] = 'loading'
      // Synchronously register a transparent 1x1 placeholder before any await, so
      // MapLibre's getImage re-check (right after the missing-image resolver is invoked)
      // succeeds and skips the "Image could not be loaded" warning. The real image
      // is swapped in below once it has loaded.
      if (!map.hasImage(imageUrl)) {
        map.addImage(imageUrl, { width: 1, height: 1, data: new Uint8Array(4) })
      }
      let response = await map.loadImage(imageUrl)
      if (response && map) {
        // replace the placeholder (remove + add, since dimensions differ)
        if (map.hasImage(imageUrl)) { map.removeImage(imageUrl) }
        map.addImage(imageUrl, response.data)
        imageState[id] = 'loaded'
      } else {
        console.warn(imageUrl + ' not found')
      }
    } catch (error) {
      // Handle errors here
      console.error(`Failed to load image ${imageUrl}: ` + error)
      imageState[id] = 'error'
    }
  }
}

// Layer properties: https://maplibre.org/maplibre-style-spec/layers/
// Expressions: https://maplibre.org/maplibre-style-spec/expressions/
// layout is fixed, paint flexible

// shared styles
// Mapbox.Draw layers prefix user properties with 'user_'
//
// Everything reading 'defaults' is a function, not a constant: a basemap can override
// the defaults (see defaults.js), so the expressions must be rebuilt on each styles() call.

// Shorthand for MapLibre coalesce expressions: styleProp(['a', 'b'], x) → ['coalesce', ['get', 'a'], ['get', 'b'], x]
const styleProp = (keys, defaultVal) => {
  const gets = keys.map(k => ['get', k])
  return defaultVal !== undefined ? ['coalesce', ...gets, defaultVal] : ['coalesce', ...gets]
}
const hasProp = key => ['any', ['has', key], ['has', 'user_' + key]]
// The url of a symbol property: an icon of a set carries its path, a pinhead icon its name or
// number, an emoji its character. Same rule as symbolUrl in helpers/functions.js. Simplestyle
// allows a number, which 'in' and 'slice' do not take.
const isInRange = (char, from, to) => ['all', ['>=', char, from], ['<=', char, to]]
const symbolUrlExpression = key => {
  const symbol = ['var', 'symbolText']
  const first = ['var', 'symbolFirst']
  return ['let', 'symbolText', ['to-string', ['get', key]],
    ['let', 'symbolFirst', ['downcase', ['slice', symbol, 0, 1]], ['case',
      ['in', '/', symbol], symbol,
      ['all', ['any', isInRange(first, 'a', 'z'), isInRange(first, '0', '9')], ['!', ['in', '\u20e3', symbol]]],
      ['concat', '/icon-sets/pinhead/', symbol, '.png'],
      ['concat', '/icon-sets/noto/', symbol, '.png']]]]
}
const sortKey = () => ['to-number', styleProp(['user_sort-key', 'sort-key'], defaults.sortKey)]
const labelColor = () => styleProp(['user_label-color', 'label-color'], defaults.labelColor)
const labelShadow = () => styleProp(['user_label-shadow', 'label-shadow'], defaults.labelShadow)
const labelShadowWidth = () => styleProp(['user_label-shadow-width', 'label-shadow-width'], defaults.labelShadowWidth)
const labelFont = () => ['coalesce', ['get', 'label-font'],
  ['case', ['==', styleProp(['user_label-font-weight', 'label-font-weight'], 'normal'), 'bold'],
    ['literal', [defaults.fontBold]], ['literal', [defaults.font]]]]

const fillColor = () => styleProp(['fill', 'user_fill'], defaults.featureColor)
const fillOpacity = () => ['to-number', styleProp(['fill-opacity', 'user_fill-opacity'], defaults.extrusionOpacity)]

// The polygon under the mouse looks as if a layer in haloColorHover at haloFillOpacityHover lay on
// it. A fill at opacity o under a tint at opacity a gives opacity o + a(1 - o), and the color moves
// to the tint by a / (o + a(1 - o)). A layer for the tint would draw every polygon again per frame.
// The paint value reads these two numbers as the variables 'opacity' and 'share'.
const hoverTint = paintValue => {
  const o = ['case', ['==', fillColor(), 'transparent'], 0, fillOpacity()]
  const a = ['case', ['boolean', ['feature-state', 'active'], false], 0,
    ['boolean', ['feature-state', 'hover'], false], defaults.haloFillOpacityHover, 0]
  // a binding cannot read its siblings, so the lets nest
  return ['let', 'o', o, 'a', a,
    ['let', 'opacity', ['+', ['var', 'o'], ['*', ['var', 'a'], ['-', 1, ['var', 'o']]]],
      ['let', 'share', ['case', ['==', ['var', 'a'], 0], 0, ['/', ['var', 'a'], ['var', 'opacity']]], paintValue]]]
}

// The name of the image of a polygon pattern, drawn by the resolver of maplibre on first use.
// KEEP IN SYNC with patternImageName() in pattern_image.js.
const patternImageExpression = () => ['concat', 'pattern-',
  styleProp(['fill-pattern', 'user_fill-pattern']), '|', polygonOutlineColor()]

const lineColor = () => styleProp(['stroke', 'user_stroke'], defaults.featureColor)
const polygonOutlineColor = () => styleProp(['stroke', 'user_stroke'], defaults.featureOutlineColor)

// A route carries more visual weight than a plain line, so it falls back to a wider default.
// KEEP IN SYNC with defaultLineWidth() in defaults.js, which is what the width slider reads.
const lineWidthDefault = () => ['case', hasProp('route'), defaults.routeWidth, defaults.lineWidth]
const strokeWidth = () => styleProp(['user_stroke-width', 'stroke-width'], lineWidthDefault())
const lineWidthMin = () => ['ceil', ['/', ['to-number', strokeWidth()], 2]]
const lineWidthMax = () => ['*', ['to-number', strokeWidth()], 2]
const outlineWidthPolygon = () => ['to-number', styleProp(['user_stroke-width', 'stroke-width'], defaults.polygonOutlineWidth)]
const lineWidth = () => [
  'interpolate',
  ['linear'],
  ['zoom'],
  8, lineWidthMin(), // At zoom level 8, the line width is min
  17, lineWidthMax() // At zoom level 17, the line width is max
]

const lineOpacity = () => ['to-number', styleProp(['stroke-opacity', 'user_stroke-opacity'], defaults.lineOpacity)]

// Thickness of one casing (edge line) side.
// 'line-gap-width' keeps the line's own width free.
// Capped at half the stroke width, so that thin lines do not get a casing that dwarfs them.
// The cap sits inside the stops because 'zoom' is only valid at the top level of 'interpolate'.
const cappedToStroke = value => ['min', value, ['/', ['to-number', strokeWidth()], 2]]
const outlineWidth = () => [
  'interpolate',
  ['linear'],
  ['zoom'],
  8, cappedToStroke(1.5),
  17, cappedToStroke(3)
]

// The halo of a selected line runs outside its casing
const lineHaloGap = () => [
  'interpolate',
  ['linear'],
  ['zoom'],
  8, ['+', lineWidthMin(), ['*', 2, cappedToStroke(1.5)]],
  17, ['+', lineWidthMax(), ['*', 2, cappedToStroke(3)]]
]

const haloOpacity = () => ['case',
  ['boolean', ['feature-state', 'active'], false], 1,
  ['boolean', ['feature-state', 'hover'], false], defaults.haloOpacityHover,
  0]

// the hover ring is wider, its lower opacity makes it look thinner
const haloWidth = () => ['case', ['boolean', ['feature-state', 'active'], false], defaults.haloWidth,
  defaults.haloWidthHover]

// The ring of a point drawn as one image is an image too, and a layout property like the image
// cannot depend on the feature-state. So the wider hover ring is a second image in a layer of its
// own, and each of the two layers shows only its state.
const activeHaloOpacity = () => ['case', ['boolean', ['feature-state', 'active'], false], 1, 0]
const hoverHaloOpacity = () => ['case', ['boolean', ['feature-state', 'active'], false], 0,
  ['boolean', ['feature-state', 'hover'], false], defaults.haloOpacityHover, 0]
// the id, ring width and opacity of the selection and the hover ring layer
const haloStates = (id, hoverId) => [[id, defaults.haloWidth, activeHaloOpacity()],
  [hoverId, defaults.haloWidthHover, hoverHaloOpacity()]]

// one color stays a constant, a feature-state case is a per vertex attribute
const haloColor = () => defaults.haloColor === defaults.haloColorHover ? defaults.haloColor
  : ['case', ['boolean', ['feature-state', 'active'], false], defaults.haloColor, defaults.haloColorHover]

const shouldScale = ['boolean', styleProp(['user_marker-scaling', 'marker-scaling']), false]
const pointColor = () => styleProp(['user_marker-color', 'marker-color'], defaults.featureColor)
// A named size of Mapbox simplestyle scales the fallback. Any other size that is not a number
// takes the fallback: a plain to-number fails on it, and MapLibre then draws no marker at all.
// KEEP IN SYNC with markerSizeOf() in defaults.js.
// The fallback is bound once: it is a 'case' that the size expressions would parse four times.
const markerSizeOr = fallback => ['let', 'fallbackSize', fallback, ['let',
  'markerSize', ['coalesce', ['get', 'user_marker-size'], ['get', 'marker-size'], ['var', 'fallbackSize']],
  ['match', ['var', 'markerSize'],
    ...Object.entries(namedMarkerSizes).flatMap(([name, factor]) => [name, ['*', factor, ['var', 'fallbackSize']]]),
    ['to-number', ['var', 'markerSize'], ['var', 'fallbackSize']]]]]
const markerShape = () => styleProp(['user_marker-shape', 'marker-shape'], 'circle')
const markerSymbol = () => styleProp(['user_marker-symbol', 'marker-symbol'], '')
// An image covers a symbol, so a symbol next to an image must not change how the point looks.
const showsSymbol = () => ['all', ['!=', markerSymbol(), ''], ['!', ['has', 'marker-image-url']]]
// A layout property or a filter takes no feature-state, but global state, see highlightFeature().
// Only a sticky selection sets it: a change rebuilds the tiles, so a halo uses feature-state.
// The expression reads the 'id' property: in the worker, ['id'] is not the promoteId value.
// ['has', 'id']: without it, a feature without an id would match while nothing is selected (null == null)
const inFront = ['any', ['boolean', ['feature-state', 'active'], false], ['boolean', ['feature-state', 'hover'], false]]
const showInFront = value => ['case', inFront, value, 0]
// the title of a point shows while it is hovered only, a selected point has its details modal
const showOnHover = value => ['case', ['boolean', ['feature-state', 'hover'], false], value, 0]
const hideInFront = value => ['case', inFront, 0, value]
const isSelected = () => ['all', ['has', 'id'], ['==', ['get', 'id'], ['global-state', 'selectedFeatureId']]]
// the selected feature shows at every zoom level
export const minZoomFilter = () => ['any', isSelected(),
  [">=", ["zoom"], ["to-number", ["coalesce", ["get", "min-zoom"], defaults.minZoom]]]]
export const maxZoomFilter = () => ['any', isSelected(),
  ["<=", ["zoom"], ["to-number", ["coalesce", ["get", "max-zoom"], defaults.maxZoom]]]]

// set default size of point depending on if there is an emoji, a shape or a marker image.
// Only a plain point gets a smaller value at low zoom: an emoji or image does not scale with
// zoom, so its background circle must not scale either.
// KEEP IN SYNC with defaultPointSize() in defaults.js, which is what the size slider reads.
const pointSizeDefault = plain => [
  'case',
  showsSymbol(),
  defaults.pointSizeEmoji,
  // a pin or a square at the plain default is too small to recognize
  ['all', ['!=', markerShape(), 'circle'], ['!', hasProp('marker-image-url')]],
  defaults.pointSizeShape,
  ['!=', markerShape(), 'circle'],
  defaults.pointSizeEmoji,
  hasProp('marker-image-url'),
  defaults.pointSizeImage,
  plain
]

const pointSizeMin = () => markerSizeOr(pointSizeDefault(defaults.pointSize))

const pointSizeMax = () => markerSizeOr(pointSizeDefault(defaults.pointSizePlain))

// With 'marker-scaling' the radius doubles per zoom level like shapeIconSize, else it grows
// linearly from min at zoom 5 to max at zoom 17. One 'interpolate' has one curve, so the
// exponential one serves both: the extra stops keep the linear case within 0.2px of a line.
const pointRadiusAt = zoom => ['case', shouldScale,
  ['*', 2 ** (zoom - 16), ['var', 'sizeMax']],
  ['+', ['var', 'sizeMin'], ['*', Math.min(1, (zoom - 5) / 12), ['-', ['var', 'sizeMax'], ['var', 'sizeMin']]]]
]

// 'zoom' must stay the input of the top level interpolate, so a factor goes into every stop.
// Each stop repeats the size expressions. With 'let' MapLibre parses them once per layer and not
// once per stop, in the main thread and in the worker. labelOffset and labelSize do the same.
export const pointSize = (factor = 1) => ['let', 'sizeMin', pointSizeMin(), 'sizeMax', pointSizeMax(),
  ['interpolate', ['exponential', 2], ['zoom'],
    ...[5, 8, 11, 14, 17, 21].flatMap(zoom => [zoom, ['*', factor, pointRadiusAt(zoom)]])
  ]]

// The halo of a plain circle starts at its radius, and the stroke of the circle covers the inner
// part. A constant added to both stops stays constant in an interpolation, so the halo keeps its width.
// A transparent outline covers nothing, so the halo starts right at the fill.
const haloOutlineSize = () => ['case', ['==', pointOutlineColor(), 'transparent'], 0, pointOutlineSize()]
const pointHaloWidth = () => ['interpolate', ['exponential', 2], ['zoom'],
  0, ['+', haloWidth(), ['case', shouldScale, 0, haloOutlineSize()]],
  21, ['+', haloWidth(), ['case', shouldScale, ['*', 32, haloOutlineSize()], haloOutlineSize()]]
]

// MapLibre draws all labels above all points, so the label on a point would draw above the point
// on top of it. A label centered on its point goes into the image of the point instead, with
// the z-order of the point. A symbol loads after the image is drawn and would cover the label.
// KEEP IN SYNC with hasCenteredLabel() in circle_image.js.
const centeredLabel = () => ['all',
  ['==', ['geometry-type'], 'Point'],
  present('label'),
  ['==', styleProp(['user_label-anchor', 'label-anchor'], defaults.labelAnchor), 'center'],
  ['!', present('label-title')],
  // an offset of [0, 0] keeps the label on the point
  ['any', ['!', ['has', 'label-offset']], ['==', ['to-string', ['get', 'label-offset']], '[0,0]']],
  ['!', ['has', 'marker-image-url']],
  ['!', showsSymbol()]
]

// A point with a shape, a symbol or a centered label leaves the circle layer and the symbol layer,
// and gets drawn as one image instead (see shapesLayerStyles). A plain circle keeps the old layers,
// so an uploaded image without a shape still renders as just the image, with nothing behind it.
// KEEP IN SYNC with isShapedPoint() in circle_image.js, which is what the prune reads.
const shapedPoint = () => ['all',
  ['==', ['geometry-type'], 'Point'],
  ['any', ['!=', markerShape(), 'circle'], showsSymbol(), centeredLabel()]
]
const plainPoint = () => ['!', shapedPoint()]

// The name of the image of a shaped marker.
// KEEP IN SYNC with shapeImageName() in circle_image.js, which is what the prune reads.
const shapeImage = () => ['concat',
  'shape-', markerShape(),
  '|', pointColor(),
  '|', pointOutlineColor(),
  '|', ['coalesce', ['get', 'marker-image-url'], markerSymbol()],
  '|', ['to-string', pointSizeMax()],
  '|0',
  // the label goes last, it can contain a '|'
  ['case', centeredLabel(),
    ['concat', '|', labelColor(), '|', labelShadow(), '|', labelShadowWidth(),
      '|', styleProp(['user_label-size', 'label-size'], ''),
      '|', styleProp(['user_label-font-weight', 'label-font-weight'], 'normal'),
      '|', ['get', 'label']],
    '']
]
// Only the halo ring of a shape, which shapes-layer-halo shows below a selected shape.
// KEEP IN SYNC with shapeHaloImageName() in circle_image.js.
// The border part says whether the shape has a border, without one the ring touches the fill.
const shapeHaloImage = width => ['concat',
  'shape-', markerShape(), '|transparent|',
  ['case', ['==', pointOutlineColor(), 'transparent'], 'transparent', 'border'],
  '||', ['to-string', pointSizeMax()], `|${width}`]

// The image is drawn at the size of the marker (see shapeCanvasSize), so it needs no scaling.
// A selected shape keeps its size, shapes-layer-halo draws the ring below it.
// Same structure as iconSizeMin/iconSizeMax, so that 'marker-scaling' keeps working
const shapeIconSize = () => ['interpolate', ['exponential', 2], ['zoom'],
  0, ['case', shouldScale, 0, 1],
  21, ['case', shouldScale, 32, 1]
]

export const pointOutlineSize = () => ['to-number', styleProp(['user_stroke-width', 'stroke-width'], defaults.pointOutlineSize)]

// The outline of a scaled circle shrinks with it, else it would keep a 2px dot at low zoom
const pointOutlineWidth = () => ['interpolate', ['exponential', 2], ['zoom'],
  0, ['case', shouldScale, 0, pointOutlineSize()],
  21, ['case', shouldScale, ['*', 32, pointOutlineSize()], pointOutlineSize()]
]
const pointOutlineColor = () => styleProp(['user_stroke', 'stroke'], defaults.featureOutlineColor)
const defaultPointOpacity = () => ['case',
  ['any', ['has', 'marker-image-url'], ['has', 'marker-symbol']],
  defaults.pointOpacitySymbol,
  defaults.pointOpacity
]
const pointOpacity = () => ['to-number', ['coalesce', ['get', 'marker-opacity'], defaultPointOpacity()]]

// factor of the original icon size (200x200)
// in case of external icon url, we don't know the size
// This is the default size for zoom=16. With each zoom level the size doubles when marker-scaling=true
export const iconSizeDefault = () => ['*', 1 / 60, markerSizeOr(defaults.markerSize)]
export const iconSizeMin = () => ['case', shouldScale,
  0, iconSizeDefault()]
export const iconSizeMax = () => ['case', shouldScale,
  ['*', 32, iconSizeDefault()], iconSizeDefault()]

const iconSize = () => [
      'interpolate',
      ["exponential", 2],
      ['zoom'],
      0, iconSizeMin(),
      21, iconSizeMax()
    ]

// const iconSizeActive = ['*', 1.1, iconSize] // icon-size is not a paint property
// This is the size for zoom=14. With each zoom level the size doubles when marker-scaling=true
const userLabelSize = styleProp(['user_label-size', 'label-size'])
// A marker above size 20 gets a bigger label, by 'growth' px per px of size. A scaled marker has
// its 'marker-size' at zoom 16, and its label grows a bit faster than the unscaled one.
const defaultLabelSize = growth => ['max', defaults.labelSize,
  ['+', defaults.labelSize, ['*', growth, ['-', pointSizeMax(), 20]]]]
const scaledLabelSize = () => ['coalesce', ...userLabelSize.slice(1), ['/', defaultLabelSize(0.4), 4]]
const staticLabelSize = () => ['coalesce', ...userLabelSize.slice(1), defaultLabelSize(0.25)]

// text-offset is in ems and takes no expression for an array, but an interpolation of two
// literal arrays builds [0, y] for any y up to 10000. The text box starts half of the extra line
// height, plus 0.1 em of the font, above the capitals, which y takes back.
const capsInset = (defaults.labelLineHeight - 1) / 2 + 0.1
const vectorY = y => ['interpolate', ['linear'], y,
  -10000, ['literal', [0, -10000]], 10000, ['literal', [0, 10000]]]
const offsetY = y => vectorY(['-', y, capsInset])

// The distance from the center of a point to its lower edge, in px. A shape canvas is
// 2 * size / FILL wide (see circle_image.js), its outline ends at SHAPE_EDGE * size. A plain circle
// gets its stroke on top of the radius. An image without a shape has an unknown aspect, the
// factor keeps the distance it always had. A pin stands on its tip, see 'icon-anchor'.
const pointEdge = () => ['case',
  ['==', markerShape(), 'pin'], 0,
  shapedPoint(), ['*', SHAPE_EDGE, pointSizeMax()],
  ['has', 'marker-image-url'], ['+', 2, ['*', 1.38, pointSizeMax()]],
  ['+', pointSizeMax(), pointOutlineSize()]
]

// Label offset based on marker size, with geometry-aware handling. The label starts 16px below
// the edge of the point. Without scaling the point has a fixed size in px. With scaling, the edge
// and the label both double per zoom level, so one em value holds at every zoom, see labelSize.
// The label of an unscaled point starts 16px below its edge
const belowEdge = (edge, fontSize) => offsetY(['/', ['+', 16, edge], fontSize])

const labelOffsetBySize = zoom => [
  'case',
  ['any',
    ['==', ['geometry-type'], 'Polygon'],
    ['==', ['geometry-type'], 'MultiPolygon']
  ],
  ['literal', [0, 0]],  // Zero offset for polygons
  ['!', shouldScale],
  belowEdge(['var', 'edge'], ['var', 'fontSize']),
  // the edge is pointEdge() at zoom 16
  offsetY(['/', ['*', 2 ** (zoom - 16), ['+', 16, ['var', 'edge']]], labelSizeAt(zoom)])
]

// MapLibre fits the box to the text size of the next integer zoom and does not resize it with
// a zoom dependent text size, so a scaled label gets no box.
const hasLabelBox = () => ['!', ['any', shouldScale,
  ['==', styleProp(['user_label-background', 'label-background'], 'badge'), 'shadow']]]
// the radius is a quarter of the line height, like the 8px corners of the 2rem controls
const boxImage = (color, fontSize) => ['concat', 'label-', color, '|',
  ['to-string', ['round', ['*', defaults.labelLineHeight / 4, fontSize]]]]
const labelBoxImage = () => ['case', hasLabelBox(), boxImage(labelShadow(), labelFontSize()), '']

// The glyphs of some fonts sit higher in their line than others (see glyphShift), so the box
// behind the label moves up by that much, in px of the text size.
const labelBoxOffset = () => {
  const shift = glyphShift(defaults.font)
  return shift ? vectorY(['*', -shift, labelFontSize()]) : ['literal', [0, 0]]
}

// A zoom dependent layout property gets evaluated at the integer zoom of the tile, so between
// two levels the offset stands still. That only shows once the label hits its maximum size and
// stops growing with the marker. The value of the next level then keeps the label clear of
// the marker, at the cost of a gap of up to one radius.

// defaultPlace: a condition for the default place below the point, whatever the label asks for.
// 'let' parses the conditions once, and not once per stop.
const labelOffset = (defaultPlace = false) => ['let', 'edge', pointEdge(), 'fontSize', labelFontSize(),
  'bySize', ['any', defaultPlace, ['all', ['!', ['has', 'label-offset']],
    ['==', styleProp(['user_label-anchor', 'label-anchor'], defaults.labelAnchor), 'top']]],
  ['step', ['zoom'], textOffset(17),
    ...[17, 18, 19, 20, 21, 22, 23].flatMap(zoom => [zoom, textOffset(zoom + 1)])
  ]]

const textOffset = zoom => [
  'case',
  ['var', 'bySize'], labelOffsetBySize(zoom),
  ['has', 'label-offset'], ['get', 'label-offset'],
  ['literal', [0, 0]]
]

// MapLibre has no trim, but 'to-number' converts a string like JavaScript does, so an empty or
// whitespace string becomes 0. Any other string that becomes 0 contains the digit 0.
const blank = text => ['all', ['==', ['to-number', text, 1], 0], ['!', ['in', '0', text]]]
const present = key => ['!', blank(['to-string', ['coalesce', ['get', key], '']])]

const labelText = () => ['to-string', ['coalesce', ['get', 'label'], ['get', 'room'], '']]
// MapLibre centers a line with a font-scale other than 1 higher in its box than a plain line.
// A title without a label is one line, so it gets the size of the title and no font-scale.
const titleOnly = () => ['all', present('label-title'), blank(labelText())]
const titleOnlyFactor = () => ['case', titleOnly(), defaults.labelTitleScale, 1]

export const labelFontSize = () => ['*', titleOnlyFactor(), [
  'case', shouldScale,
  ['to-number', scaledLabelSize()],
  ['to-number', staticLabelSize()]]]

// A scaled label renders 'label-size' at zoom 14 and doubles per level, like its marker.
// The 254 caps the stop at zoom 17, so it scales the curve below 17 down instead of only
// flattening its top: every 'label-size' from 254/8 upwards then renders the same up to 17.
// Above 17 the cap flattens the curve, so the label of a big marker stops growing there.
// Only valid inside a 'let' that binds 'fontSize' to labelFontSize().
const labelSizeAt = zoom => [
  "min",
  ['case', shouldScale,
    ['*', 2 ** (zoom - 14), ['var', 'fontSize']], ['var', 'fontSize']],
  254 // max map font size
]

// Cannot move 'shouldScale' condition above 'interpolate' due to maplibre style restriction
const labelSize = () => ['let', 'fontSize', labelFontSize(), [
  'interpolate',
  ["exponential", 2],
  ['zoom'],
  0, ['case', shouldScale, 0, ['var', 'fontSize']], // At zoom 0
  ...[17, 18, 19, 20, 21, 22, 23, 24].flatMap(zoom => [zoom, labelSizeAt(zoom)])
]]

const coveredImageOpacity = 0.5
// see dimCoveredImages. A hovered or selected image shows in full.
const isCoveredImage = () => ['all', ['boolean', ['feature-state', 'covered'], false],
  ['!', ['boolean', ['feature-state', 'active'], false]],
  ['!', ['boolean', ['feature-state', 'hover'], false]]]

// Shared configuration for symbols layers
function symbolsLayerStyles(mode) {
  const flatMode = mode === 'flat'
  const layerId = flatMode ? 'symbols-layer-flat' : 'symbols-layer'
  const haloId = flatMode ? 'symbols-layer-halo-flat' : 'symbols-layer-halo'
  const haloHoverId = flatMode ? 'symbols-layer-halo-hover-flat' : 'symbols-layer-halo-hover'

  const image = ['coalesce',
    ['get', 'marker-image-url'],
    // replacing marker-symbol value with path to emoji png
    ['case',
      ['!=', ['get', 'marker-symbol'], ''],
      symbolUrlExpression('marker-symbol'),
      '']
  ]

  // Shared layout properties
  const sharedLayout = {
    'symbol-sort-key': sortKey(),
    'icon-image': image,
    'icon-size': iconSize(),
    'icon-overlap': 'always', // https://maplibre.org/maplibre-style-spec/layers/#icon-overlap
    'icon-rotate': ['coalesce', ['get', 'marker-rotate'], 0],
    // A flat icon lies on the ground, so symbols stay visible on it. An upright icon claims its
    // place, else a route badge or a label below it would show around the icon.
    'icon-ignore-placement': flatMode
  }

  // Mode-specific layout properties
  const modeSpecificLayout = flatMode ? {
    'icon-pitch-alignment': 'map', // same pitch angle as map
    // If icons/text are projected on map surface ('map') or not ('viewport', default)
    // Cannot get changed with data expressions
    'icon-rotation-alignment': 'map',
    'icon-ignore-placement': true,
    'icon-allow-overlap': true,
  } : {
    'icon-pitch-alignment': 'viewport'
  }

  // Shared paint properties
  const sharedPaint = {
    'icon-opacity': pointOpacity()
  }

  const zoomAndMode = [
    flatMode ? ['==', ['get', 'flat'], true] : ['!=', ['get', 'flat'], true],
    minZoomFilter(),
    maxZoomFilter()
  ]

  return {
    // the ring around the outline of a selected image, see haloImage
    ...Object.fromEntries(haloStates(haloId, haloHoverId).map(([id, width, opacity]) => [id, {
      id,
      type: 'symbol',
      filter: ['all', ['has', 'marker-image-url'], plainPoint(), ...zoomAndMode],
      layout: {
        ...sharedLayout,
        ...modeSpecificLayout,
        'icon-image': ['concat', `halo|${width}|`,
          ['to-string', markerSizeOr(defaults.markerSize)], '|', image]
      },
      paint: { 'icon-opacity': opacity, 'icon-color': haloColor() }
    }])),
    [layerId]: {
      id: layerId,
      type: 'symbol',
      filter: ['all',
        ['any', ['has', 'marker-image-url'], ['has', 'marker-symbol']],
        // a shaped marker carries its symbol inside its own image
        plainPoint(),
        flatMode ? ['==', ['get', 'flat'], true] : ['!=', ['get', 'flat'], true],
        minZoomFilter(),
        maxZoomFilter()
      ],
      layout: {
        ...sharedLayout,
        ...modeSpecificLayout
      },
      paint: flatMode ? sharedPaint : {
        'icon-opacity': ['case', isCoveredImage(), ['*', coveredImageOpacity, pointOpacity()], pointOpacity()]
      }
    }
  }
}

// A shaped marker is one image: the shape and the symbol on it. See circle_image.js.
function shapesLayerStyles(mode) {
  const flatMode = mode === 'flat'
  const layerId = flatMode ? 'shapes-layer-flat' : 'shapes-layer'
  const haloId = flatMode ? 'shapes-layer-halo-flat' : 'shapes-layer-halo'
  const haloHoverId = flatMode ? 'shapes-layer-halo-hover-flat' : 'shapes-layer-halo-hover'

  const filter = ['all',
    shapedPoint(),
    flatMode ? ['==', ['get', 'flat'], true] : ['!=', ['get', 'flat'], true],
    minZoomFilter(),
    maxZoomFilter()
  ]
  const layout = {
    'symbol-sort-key': sortKey(),
    'icon-image': shapeImage(),
    'icon-size': shapeIconSize(),
    // the tip of a pin marks the coordinate, the other shapes sit on it
    'icon-anchor': ['case', ['==', markerShape(), 'pin'], 'bottom', 'center'],
    'icon-overlap': 'always',
    'icon-rotate': ['coalesce', ['get', 'marker-rotate'], 0],
    'icon-ignore-placement': flatMode, // see symbols-layer
    ...(flatMode ? {
      'icon-pitch-alignment': 'map',
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true
    } : { 'icon-pitch-alignment': 'viewport' })
  }

  return {
    ...Object.fromEntries(haloStates(haloId, haloHoverId).map(([id, width, opacity]) => [id, {
      id,
      type: 'symbol',
      filter,
      layout: {
        ...layout,
        'icon-image': shapeHaloImage(width),
        'icon-offset': ['case', ['==', markerShape(), 'pin'], ['literal', [0, haloPad()]], ['literal', [0, 0]]]
      },
      paint: { 'icon-opacity': opacity, 'icon-color': haloColor() }
    }])),
    [layerId]: {
      id: layerId,
      type: 'symbol',
      filter,
      layout,
      paint: {
        'icon-opacity': pointOpacity()
      }
    }
  }
}

// A ring around a selected plain circle. The circle stays transparent, the point covers it.
function pointHaloStyles(mode) {
  const flatMode = mode === 'flat'
  const layerId = flatMode ? 'points-layer-halo-flat' : 'points-layer-halo'

  return {
    [layerId]: {
      id: layerId,
      type: 'circle',
      filter: ['all',
        ['==', ['geometry-type'], 'Point'],
        ['!=', ['get', 'meta'], 'midpoint'],
        ['!=', ['get', 'meta'], 'vertex'],
        flatMode ? ['==', ['get', 'flat'], true] : ['!=', ['get', 'flat'], true],
        ['!', ['has', 'point_count']],
        ['!', ['has', 'marker-image-url']],
        ['!', ['has', 'route-extras-label']],
        plainPoint(),
        minZoomFilter(),
        maxZoomFilter()],
      paint: {
        ...(flatMode ? { 'circle-pitch-alignment': 'map' } : {}),
        'circle-pitch-scale': 'map',
        'circle-radius': pointSize(),
        'circle-color': 'transparent',
        'circle-stroke-color': haloColor(),
        'circle-stroke-width': pointHaloWidth(),
        'circle-stroke-opacity': haloOpacity()
      }
    }
  }
}

// Shared configuration for text layers
function textLayerStyles(mode) {
  const flatMode = mode === 'flat'
  const layerId = flatMode ? 'text-layer-flat' : 'text-layer'

  const textFont = { 'text-font': labelFont() }

  // Shared layout properties
  const sharedLayout = {
    // 'label-title' is a heading above the label: its own format section, because one text layer
    // has one text-size and only a section can scale off it. Empty section = no heading, no change.
    'text-field': [
      'format',
      ['case', present('label-title'), ['concat', ['get', 'label-title'], '\n'], ''],
      { ...textFont, 'font-scale': ['case', titleOnly(), 1, defaults.labelTitleScale] },
      labelText(),
      textFont
    ],
    'text-size': labelSize(),
    'text-font': [defaults.font],
    'text-letter-spacing': ['coalesce', ['get', 'label-letter-spacing'], defaults.labelLetterSpacing],
    'text-anchor': styleProp(['user_label-anchor', 'label-anchor'], defaults.labelAnchor),
    // labelOffset is now geometry-aware: 0 for polygons, scaled for points
    // default to dynamic labelOffset if not set
    'text-offset': labelOffset(),
    'text-justify': ['coalesce', ['get', 'label-justify'], 'auto'],
    // in ems of the text-size, which is bigger for a title without a label
    'text-max-width': ['/', ['coalesce', ['get', 'label-max-width'], defaults.labelMaxWidth], titleOnlyFactor()],
    'text-line-height': defaults.labelLineHeight, // no dynamic value possible
    // a box in the shadow color behind the text, drawn on demand (see loadImage)
    'icon-image': labelBoxImage(),
    'icon-text-fit': 'both',
    'icon-text-fit-padding': [0, 8, 0, 8],
    'icon-offset': labelBoxOffset(),
    // The label of an extruded polygon floats in the middle of the extrusion. 'fill-extrusion-height'
    // is the height of its top above the ground, not its size, see extrusionBucketLayers.
    'symbol-height-offset': ['case',
      ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        ['>', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0]],
      ['/', ['+',
        ['to-number', styleProp(['fill-extrusion-base', 'user_fill-extrusion-base'], 0), 0],
        ['to-number', styleProp(['fill-extrusion-height', 'user_fill-extrusion-height'], 0), 0]], 2],
      0],
    // TODO: sort keys on text are ascending, on symbols descending???
    // The lowest key gets placed first, so the label of the selected feature wins a collision.
    // A copy of the label in a layer on top would fade in while the original fades out.
    'symbol-sort-key': ['case', isSelected(), -200000, ['-', 1000, sortKey()]]
  }

  // Mode-specific layout properties
  const modeSpecificLayout = flatMode ? {
    // make sure 'flat' text is always shown
    'text-ignore-placement': true, // show on collision
    'text-allow-overlap': true,
    'text-rotation-alignment': 'map',
    'icon-ignore-placement': true,
    'icon-allow-overlap': true,
    'icon-rotation-alignment': 'map',
    'icon-pitch-alignment': 'map'
  } : {
    'text-ignore-placement': false, // hide on collision, no data-driven styling
    'text-rotation-alignment': 'viewport',
    'symbol-placement': 'point' // TODO: cannot set proper value for polygons and lines here?
  }

  // Shared paint properties
  const sharedPaint = {
    'icon-opacity': 0.8, // same as the background of a description banner, see map.css
    'text-color': labelColor(),
    'text-halo-color': labelShadow(),
    'text-halo-width': ['case', hasLabelBox(), 0, labelShadowWidth()]
  }

  const isPolygon = ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']]
  // a blank label would still show its box
  const hasLabel = ['any', present('label'), present('label-title')]
  // the label of a point below another point, see hideCoveredLabels
  const notCovered = ['any', isSelected(), ['!', ['has', 'id']],
    ['!', ['in', ['concat', '|', ['get', 'id'], '|'], ['to-string', ['global-state', 'coveredLabels']]]]]
  // the cheap checks first
  const kindFilter = [
    ['!=', ['geometry-type'], 'LineString'], // line labels are in 'line-labels'
    ['!=', ['geometry-type'], 'MultiLineString'], // line labels are in 'line-labels'
    flatMode ? ['==', ['get', 'flat'], true] : ['!=', ['get', 'flat'], true]
  ]
  const restFilter = [
    ['!', centeredLabel()], // a centered label is part of the image of the point
    minZoomFilter(),
    maxZoomFilter()
  ]
  const style = {
    id: layerId,
    type: 'symbol',
    filter: ['all', ...kindFilter, hasLabel, notCovered, ...restFilter],
    layout: {
      ...sharedLayout,
      ...modeSpecificLayout
    },
    paint: sharedPaint
  }
  if (flatMode) { return { [layerId]: style } }

  // The label of the hovered or selected feature on top of all labels, like the front points.
  // Hover cannot use the sort key of the selection: it reads global state, and a change of
  // global state rebuilds the tiles. The copy places every label, but shows only the one in front.
  // A point whose label does not show its title shows the title there instead, in the default
  // place and the look of its label. A centered label is in the image, see 'text-layer-title-front'.
  // A polygon gets a label per part and per tile piece. Only collision hides the copies, so its
  // label stays in the layer below.
  const title = ['to-string', styleProp(['title', 'user_title', 'name', 'user_name'], '')]
  const showsTitle = ['let', 'title', title, ['all', ['==', ['geometry-type'], 'Point'], ['!', blank(['var', 'title'])],
    ['!=', ['var', 'title'], labelText()], ['!=', ['var', 'title'], ['to-string', ['coalesce', ['get', 'label-title'], '']]]]]
  const overlapAll = { 'text-allow-overlap': true, 'text-ignore-placement': true, 'icon-allow-overlap': true, 'icon-ignore-placement': true }
  const frontPaint = { 'text-opacity': showInFront(1), 'icon-opacity': showInFront(sharedPaint['icon-opacity']) }
  const titlePaint = { 'text-opacity': showOnHover(1), 'icon-opacity': showOnHover(sharedPaint['icon-opacity']) }
  const titleSize = defaultLabelSize(0.25)
  return {
    [layerId]: {
      ...style,
      paint: {
        ...sharedPaint,
        'text-opacity': ['case', isPolygon, 1, hideInFront(1)],
        'icon-opacity': ['case', isPolygon, sharedPaint['icon-opacity'], hideInFront(sharedPaint['icon-opacity'])]
      }
    },
    'text-layer-front': {
      ...style,
      id: 'text-layer-front',
      // a covered label shows while it is hovered
      filter: ['all', ...kindFilter, ['!', isPolygon], ['any', hasLabel, showsTitle], ...restFilter],
      layout: {
        ...style.layout,
        'text-field': ['case', showsTitle, ['format', title, textFont], style.layout['text-field']],
        'text-anchor': ['case', showsTitle, 'top', style.layout['text-anchor']],
        'text-offset': labelOffset(showsTitle),
        ...overlapAll
      },
      paint: {
        ...sharedPaint,
        'text-opacity': ['case', showsTitle, titlePaint['text-opacity'], frontPaint['text-opacity']],
        'icon-opacity': ['case', showsTitle, titlePaint['icon-opacity'], frontPaint['icon-opacity']]
      }
    },
    // The title of a point with a centered label. The label-* properties style the label in the
    // image, so the title gets the look and the place of a default label.
    // ponytail: no 'marker-scaling', the title gets the size and the place of an unscaled marker
    'text-layer-title-front': {
      id: 'text-layer-title-front',
      type: 'symbol',
      filter: ['all', centeredLabel(), showsTitle, ['!=', ['get', 'flat'], true], minZoomFilter(), maxZoomFilter()],
      layout: {
        'text-field': title,
        'text-font': [defaults.font],
        'text-size': titleSize,
        'text-anchor': 'top',
        'text-offset': belowEdge(pointEdge(), titleSize),
        'text-max-width': defaults.labelMaxWidth,
        'text-line-height': defaults.labelLineHeight,
        'icon-image': boxImage(defaults.labelShadow, titleSize),
        'icon-text-fit': 'both',
        'icon-text-fit-padding': [0, 8, 0, 8],
        'icon-offset': labelBoxOffset(),
        ...overlapAll
      },
      paint: { 'text-color': defaults.labelColor, ...titlePaint }
    }
  }
}

// Falls back to fill-opacity, so the polygon opacity slider also sets the extrusion opacity.
// While a geometry is edited, the extrusions fade so the edit handles show through.
const extrusionOpacity = () => ['case', ['==', ['global-state', 'editingGeometry'], true], 0.5,
  ['to-number', styleProp(['fill-extrusion-opacity', 'user_fill-extrusion-opacity', 'fill-opacity', 'user_fill-opacity'],
    defaults.extrusionOpacity)]]

// A transparent 'fill' or 'stroke' makes the extrusion invisible. Use the default color.
const extrusionColor = () => {
  const color = styleProp(['fill-extrusion-color', 'user_fill-extrusion-color', 'fill', 'user_fill'], defaults.featureColor)
  return ['case', ['==', color, 'transparent'], defaults.featureColor, color]
}

// A selected extrusion turns darker as a whole. MapLibre has no darken(), so the channels of the
// color get scaled down.
const activeExtrusionColor = () => {
  const rgba = ['to-rgba', ['to-color', extrusionColor()]]
  return ['rgba', ...[0, 1, 2].map(i => ['*', defaults.extrusionActiveShade, ['at', i, rgba]]), ['at', 3, rgba]]
}

// Draws the ground below the extrusion. Without the attribute, only a based
// extrusion gets one. On the ground the extrusion covers its own shadow.
const extrusionShadow = () => ['boolean',
  styleProp(['fill-extrusion-shadow', 'user_fill-extrusion-shadow']),
  ['>', ['to-number', styleProp(['fill-extrusion-base', 'user_fill-extrusion-base'], 0)], 0]
]

export function styles () {
  const styleDefs = {
    // ground below an extruded polygon, darker when selected
    'polygon-layer-extruded-shadow': {
      id: 'polygon-layer-extruded-shadow',
        type: 'fill',
          filter: ['all',
            ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
            ['>', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0],
            extrusionShadow(),
            minZoomFilter(),
            maxZoomFilter()],
            paint: {
              'fill-color': defaults.extrudedShadowColor,
              'fill-opacity': [
                "case",
                ['boolean', ['feature-state', 'active'], false],
                defaults.extrudedShadowOpacityActive,
                defaults.extrudedShadowOpacity]
      }
    },
    'polygon-layer': {
      id: 'polygon-layer',
      type: 'fill',
      filter: ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        ['==', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0],
        minZoomFilter(),
        maxZoomFilter()],
      paint: {
        'fill-color': hoverTint(['interpolate', ['linear'], ['var', 'share'],
          0, ['to-color', fillColor()], 1, defaults.haloColorHover]),
        'fill-opacity': hoverTint(['var', 'opacity'])
      }
    },
    // The tile of the pattern is transparent between its marks, so the fill color of the
    // polygon-layer below stays the background of the pattern.
    'polygon-layer-pattern': {
      id: 'polygon-layer-pattern',
      type: 'fill',
      filter: ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        hasProp('fill-pattern'),
        ['==', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0],
        minZoomFilter(),
        maxZoomFilter()],
      paint: {
        'fill-pattern': patternImageExpression(),
        'fill-opacity': fillOpacity()
      }
    },
    'polygon-layer-extrusion': {
      id: 'polygon-layer-extrusion',
      type: 'fill-extrusion',
      filter: ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        ['>', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'fill-extrusion-rounded-corner-distance': defaults.extrusionCornerRadius
      },
      paint: {
        'fill-extrusion-color': ['case', ['boolean', ['feature-state', 'active'], false],
          activeExtrusionColor(), extrusionColor()],
        'fill-extrusion-height': ['to-number', styleProp(['fill-extrusion-height', 'user_fill-extrusion-height'], 0)],
        'fill-extrusion-base': ['to-number', styleProp(['fill-extrusion-base', 'user_fill-extrusion-base'], 0)],
        'fill-extrusion-opacity': extrusionOpacity(),
        'fill-extrusion-ambient-occlusion-wall-intensity': defaults.extrusionWallOcclusionIntensity,
        'fill-extrusion-ambient-occlusion-wall-radius': defaults.extrusionWallOcclusionRadius
      }
    },
    // polygon outlines
    'polygon-layer-outline': {
      id: 'polygon-layer-outline',
      type: 'line',
      filter: ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'line-join': 'round',
        'line-cap': 'round'
      },
      paint: {
        'line-color': polygonOutlineColor(),
        'line-width': outlineWidthPolygon(),
        'line-opacity': lineOpacity()
      }
    },
    // runs outside the outline of a selected polygon, so the outline keeps its color
    'polygon-layer-halo': {
      id: 'polygon-layer-halo',
      type: 'line',
      filter: ['all',
        ['any', ['==', ['geometry-type'], 'Polygon'], ['==', ['geometry-type'], 'MultiPolygon']],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'line-join': 'round',
        'line-cap': 'round'
      },
      paint: {
        'line-color': haloColor(),
        // the tiles of a geojson source rewind every ring, so the outside of the polygon is
        // always on the same side of the line, including the inside of a hole
        'line-offset': ['-', 0, ['+', ['/', outlineWidthPolygon(), 2], ['/', haloWidth(), 2]]],
        'line-width': haloWidth(),
        'line-opacity': haloOpacity()
      }
    },
    // line outlines
    'line-layer-outline': {
      id: 'line-layer-outline',
      type: 'line',
      filter: ['all',
        ['==', ['geometry-type'], 'LineString'],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'line-join': 'round',
        'line-cap': 'round'
      },
      paint: {
        'line-color': defaults.featureOutlineColor,
        // casing: only the two strips beside the line are drawn, the line itself covers the gap
        'line-gap-width': lineWidth(),
        'line-width': outlineWidth(),
        'line-opacity': lineOpacity()
      }
    },
    'line-layer-halo': {
      id: 'line-layer-halo',
      type: 'line',
      filter: ['all',
        ['==', ['geometry-type'], 'LineString'],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'line-join': 'round',
        'line-cap': 'round'
      },
      paint: {
        'line-color': haloColor(),
        'line-gap-width': lineHaloGap(),
        'line-width': haloWidth(),
        'line-opacity': haloOpacity()
      }
    },
    // lines
    'line-layer': {
      id: 'line-layer',
      type: 'line',
      filter: ['all',
        ['==', ['geometry-type'], 'LineString'],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'line-join': 'round',
        'line-cap': 'round',
        'line-sort-key': sortKey()
      },
      paint: {
        'line-color': lineColor(),
        'line-width': lineWidth(),
        'line-opacity': lineOpacity(),
        'line-dasharray': [
          "case",
          ["==", ["get", "stroke-dasharray"], true], ["literal", defaults.lineDashArray],
          ["literal", [1 , 0]]
        ]
      }
    },
    ...pointHaloStyles('flat'),
    ...pointHaloStyles('viewport'),
    'points-layer-flat': {
      id: 'points-layer-flat',
      type: 'circle',
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "meta"], "midpoint"],
        ["!=", ["get", "meta"], "vertex"],
        ['==', ['get', 'flat'], true],
        ["!", ["has", "point_count"]],
        ["!", ["has", "marker-image-url"]],
        ["!", ["has", "route-extras-label"]],
        plainPoint(),
        minZoomFilter(),
        maxZoomFilter()],
      paint: {
        "circle-pitch-alignment": "map",
        'circle-pitch-scale': 'map', // points get bigger when camera is closer
        'circle-radius': pointSize(),
        'circle-color': pointColor(),
        'circle-opacity': pointOpacity(),
        'circle-blur': defaults.pointBlur,
        'circle-stroke-color': pointOutlineColor(),
        'circle-stroke-width': pointOutlineWidth(),
        'circle-stroke-opacity': ['to-number', ["min", 1, ['+', pointOpacity(), 0.2]]]
      },
      layout: {
        'circle-sort-key': sortKey()
      }
    },
    'points-layer': {
      id: 'points-layer',
      type: 'circle',
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        ["!=", ["get", "meta"], "midpoint"],
        ["!=", ["get", "meta"], "vertex"],
        ['!=', ['get', 'flat'], true],
        ["!", ["has", "point_count"]],
        ["!", ["has", "marker-image-url"]],
        ["!", ["has", "route-extras-label"]],
        plainPoint(),
        minZoomFilter(),
        maxZoomFilter()
      ],
      paint: {
        'circle-pitch-scale': 'map', // points get bigger when camera is closer
        'circle-radius': pointSize(),
        'circle-color': pointColor(),
        'circle-opacity': pointOpacity(),
        'circle-blur': defaults.pointBlur,
        'circle-stroke-color': pointOutlineColor(),
        'circle-stroke-width': pointOutlineWidth(),
        'circle-stroke-opacity': ["min", 1, ['+', pointOpacity(), 0.2]]
      },
      layout: {
        // sort-key is only effective within same layer
        'circle-sort-key': sortKey()
      }
    },
    'heatmap-layer': {
      id: 'heatmap-layer',
      type: 'heatmap',
      filter: [
        "all",
        ["==", ["geometry-type"], "Point"],
        minZoomFilter(),
        maxZoomFilter()
      ],
      paint: {
        'heatmap-opacity': defaults.heatmapOpacity,
        'heatmap-intensity': defaults.heatmapIntensity,
        'heatmap-radius': defaults.heatmapRadius
      }
    },
    // support symbols on all feature types (projected on map surface or viewport)
    ...symbolsLayerStyles('flat'),
    ...symbolsLayerStyles('viewport'),
    ...shapesLayerStyles('flat'),
    ...shapesLayerStyles('viewport'),
    // Line labels sometimes get rendered wrong when line is extruded
    'line-labels': {
      id: 'line-labels',
      type: 'symbol',
      filter: ['all',
        ['any',
          ['==', ['geometry-type'], 'LineString'],
          ['==', ['geometry-type'], 'MultiLineString']
        ],
        ['has', 'label'],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        'symbol-placement': 'line',
        // font goes in a 'format' section: the layout property itself rejects
        // data-driven expressions ('output values must be literals')
        'text-field': ['format', styleProp(['user_label', 'label']), { 'text-font': labelFont() }],
        'text-font': [defaults.font],
        'text-size': defaults.lineLabelSize,
        'text-max-angle': defaults.lineLabelMaxAngle,
        'text-keep-upright': true,
        'text-rotation-alignment': 'map',
        'symbol-spacing': defaults.lineLabelSpacing,
        // the label of the selected line wins a collision
        'symbol-sort-key': ['case', isSelected(), 0, 1]
      },
      paint: {
        'text-color': labelColor(),
        'text-halo-color': labelShadow(),
        'text-halo-width': labelShadowWidth()
      }
    },
    'line-label-symbol': {
      id: "line-label-symbol",
      type: "symbol",
      filter: ['all',
        ['any',
          ['==', ['geometry-type'], 'LineString'],
          ['==', ['geometry-type'], 'MultiLineString']
        ],
        // Line symbols don't work in combination with extrusion
        ['==', ['coalesce', ['get', 'fill-extrusion-height'], 0], 0],
        ['any',
          ["has", "stroke-image-url"],
          ["has", "stroke-symbol"]
        ],
        minZoomFilter(),
        maxZoomFilter()],
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 100, // distance in pixels, only works with 'line'
        'icon-image': ['coalesce',
          ['get', 'stroke-image-url'],
          // replacing stroke-symbol value with path to emoji png
          ['case',
            ['has', 'stroke-symbol'],
            symbolUrlExpression('stroke-symbol'),
            '']],
        "icon-rotation-alignment": "viewport",
        // interpolate must be top-level for "zoom" — case is per stop instead.
        // stroke-symbol (emoji): fixed 0.35; stroke-image-url (osmc badge): zoom-interpolated.
        "icon-size": ["interpolate", ["exponential", 1.5], ["zoom"],
          12, ['case', ['has', 'stroke-symbol'], 0.35, 1.1],
          18, ['case', ['has', 'stroke-symbol'], 0.35, 1.8]
        ]
      },
      paint: {
        "icon-opacity": 1
      }
    },
    ...textLayerStyles('flat'),
    ...textLayerStyles('viewport')
  }
  for (const id of frontStyleNames) {
    const style = styleDefs[id.replace(/-front$/, '')]
    const paint = Object.fromEntries(Object.entries(style.paint)
      .map(([key, value]) => [key, key.endsWith('-opacity') ? showInFront(value) : value]))
    // A front copy sits above the other symbol layers, so a claimed place would hide their labels.
    const front = style.type === 'symbol' ? { layout: { ...style.layout, 'icon-ignore-placement': true } } : {}
    styleDefs[id] = { ...style, ...front, id, paint }
  }
  // Walls are built from short quads (see extrusion.js). Rounded corners and the vertical
  // gradient shade every quad on its own, which shows each seam as a dark band.
  const extrusion = styleDefs['polygon-layer-extrusion']
  styleDefs['polygon-layer-extrusion-wall'] = {
    ...extrusion,
    id: 'polygon-layer-extrusion-wall',
    layout: { 'fill-extrusion-rounded-corner-distance': 0 },
    paint: { ...extrusion.paint, 'fill-extrusion-vertical-gradient': false }
  }
  return styleDefs
}

export function clusterStyles(icon, color=null) {
  const icon_image = icon ? symbolUrl(icon) : ''

  // background when no cluster icon is provided
  const clusterPoints = {
      id: 'cluster_points',
      type: 'circle',
      filter: ['has', 'point_count'],
      paint: {
        'circle-pitch-scale': 'map', // points get bigger when camera is closer
        'circle-radius': defaults.clusterRadius,
        'circle-color': color || pointColor(),
        'circle-blur': defaults.pointBlur,
        'circle-stroke-color': pointOutlineColor(),
        'circle-stroke-width': pointOutlineSize(),
        'circle-stroke-opacity': ["min", 1, ['+', pointOpacity(), 0.2]]
      }
    }

  const clusterCircles = {
      id: 'cluster_circles',
      type: 'symbol',
      filter: ['has', 'point_count'],
      layout: {
        'icon-image': icon_image,
        'icon-size': ['min', ['+', 0.5, ['*', 0.01, ['get', 'point_count']]], 0.75],
        'icon-overlap': 'always'
      }
    }

  const clusterLabels = {
      'id': 'cluster_labels',
      type: 'symbol',
      filter: ['has', 'point_count'],
      layout: {
        'text-field': '{point_count_abbreviated}',
        'text-font': [defaults.font],
        'text-size': defaults.clusterLabelSize
      },
      paint: {
        'text-color': defaults.clusterLabelColor,
        'text-halo-color': defaults.clusterLabelShadow,
        'text-halo-width': defaults.clusterLabelShadowWidth
      }
    }

  return [...(!icon ? [clusterPoints] : []), ...(icon ? [clusterCircles] : []), clusterLabels ]
}

export function setSource (style, sourceName) {
  return { ...style, source: sourceName, id: style.id + '_' + sourceName }
}
