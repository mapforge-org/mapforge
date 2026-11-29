import { sendMessage } from 'channels/map_channel'
import * as dom from 'helpers/dom'
import * as functions from 'helpers/functions'
import { hideContextMenu } from 'maplibre/controls/context_menu'
import { resetEditControls } from 'maplibre/controls/edit'
import { initializeGeoLocateControl } from 'maplibre/controls/geolocate'
import { initializeSearchControl } from 'maplibre/controls/search'
import { draw, unselect } from 'maplibre/edit'
import { featureIcon, getFeatureTypeName, resetHighlightedFeature } from 'maplibre/feature'
import { garminCourseUrl } from 'maplibre/feature/details'
import { activeLayer, layers, moveFeature, orderLayers } from 'maplibre/layers/layers'
import { map, mapProperties, sortLayers } from 'maplibre/map'

export class ControlGroup {
  constructor (controls) {
    this.controls = controls
  }

  onAdd (map) {
    this.container = document.createElement('div')
    this.container.className = 'maplibregl-ctrl maplibregl-ctrl-group'

    // Add each control to the container
    this.controls.forEach(control => {
      this.container.appendChild(control.onAdd(map))
    })

    return this.container
  }

  onRemove (map) {
    this.controls.forEach(control => {
      control.onRemove(map)
    })
    this.container.parentNode.removeChild(this.container)
    this.map = undefined
  }
}

export class MapSettingsControl {
  constructor (_options) {
    this._container = document.createElement('div')
    this._container.innerHTML = `<button class="maplibregl-ctrl-btn maplibregl-ctrl-map" type="button" title="${window.__('Map settings')}" aria-label="${window.__('Map settings')}" aria-pressed="false"><b><i class="bi bi-globe-americas"></i></b></button>`
    this._container.onclick = function (e) {
      const modal = document.querySelector('#settings-modal')
      if (modal.classList.contains('show')) {
        resetControls()
      } else {
        resetControls()
        if (draw) { resetEditControls() }
        initSettingsModal()
        e.currentTarget.querySelector('button').classList.add('active')
        modal.classList.add('show')
        window.history.pushState({ modal: 'settings' }, '', `${window.location.pathname}#settings`)
      }
    }
  }

  onAdd (map) {
    map.getCanvas().appendChild(this._container)
    return this._container
  }

  onRemove () {
    if (this._container.parentNode) {
      this._container.parentNode.removeChild(this._container)
    }
  }
}

export class MapShareControl {
  constructor (_options) {
    this._container = document.createElement('div')
    this._container.innerHTML = `<button class="maplibregl-ctrl-btn maplibregl-ctrl-share" type="button" title="${window.__('Share map')}" aria-label="${window.__('Share map')}" aria-pressed="false"><b><i class="bi bi-share-fill"></i></b></button>`
    this._container.onclick = function (e) {
      const modal = document.querySelector('#share-modal')
      if (modal.classList.contains('show')) {
        resetControls()
      } else {
        resetControls()
        if (draw) { resetEditControls() }
        e.currentTarget.querySelector('button').classList.add('active')
        modal.classList.add('show')
        const galleryToggle = document.querySelector('#map-gallery-toggle')
        if (galleryToggle) {
          galleryToggle.checked = mapProperties['view_permission'] === 'listed'
        }
        window.history.pushState({ modal: 'share' }, '', `${window.location.pathname}#share`)
      }
    }
  }

  onAdd (map) {
    map.getCanvas().appendChild(this._container)
    return this._container
  }

  onRemove () {
    if (this._container.parentNode) {
      this._container.parentNode.removeChild(this._container)
    }
  }
}

export class MapLayersControl {
  constructor (_options) {
    this._container = document.createElement('div')
    this._container.innerHTML = '<button class="maplibregl-ctrl-btn maplibregl-ctrl-layers" ' +
      `type="button" title="${window.__('Map layers')}" aria-label="${window.__('Map layers')}" aria-pressed="false">` +
      '<b><i class="bi bi-stack"></i></b></button>'
    this._container.onclick = function (e) {
      const modal = document.querySelector('#layers-modal')
      if (modal.classList.contains('show')) {
        resetControls()
      } else {
        resetControls()
        if (draw) { resetEditControls() }
        e.currentTarget.querySelector('button').classList.add('active')
        modal.classList.add('show')
        initLayersModal()
        window.history.pushState({ modal: 'layers' }, '', `${window.location.pathname}#layers`)
      }
    }
  }

  onAdd (map) {
    map.getCanvas().appendChild(this._container)
    return this._container
  }

  onRemove () {
    if (this._container.parentNode) {
      this._container.parentNode.removeChild(this._container)
    }
  }
}

export class ConnectionStatusControl {
  constructor(_options) {
    this._container = document.createElement('div')
    this._container.classList.add('hidden')
    this._container.innerHTML = `<button class="maplibregl-ctrl-btn maplibregl-ctrl-connection" type="button" title="${window.__('Connection error')}" aria-label="${window.__('Connection error')}" aria-pressed="false"><b><i class="bi bi-wifi-off"></i></b></button>`
  }

  onAdd(map) {
    map.getCanvas().appendChild(this._container)
    return this._container
  }

  onRemove() {
    if (this._container.parentNode) {
      this._container.parentNode.removeChild(this._container)
    }
  }
}

// initialize settings modal with default map values from mapProperties
export function initSettingsModal () {
  functions.e('#settings-modal', e => {
    if (mapProperties.name) { e.setAttribute('data-map--settings-map-name-value', mapProperties.name) }
    e.setAttribute('data-map--settings-map-description-value', mapProperties.description || '')
    e.setAttribute('data-map--settings-base-map-value', mapProperties.base_map)
    e.setAttribute('data-map--settings-map-terrain-value', mapProperties.terrain)
    e.setAttribute('data-map--settings-map-hillshade-value', mapProperties.hillshade)
    e.setAttribute('data-map--settings-map-contours-value', mapProperties.contours)
    e.setAttribute('data-map--settings-map-globe-value', mapProperties.globe)
    e.setAttribute('data-map--settings-default-pitch-value', Math.round(mapProperties.pitch || map?.getPitch() || 0))
    if (mapProperties.zoom) {
      e.setAttribute('data-map--settings-default-zoom-value', parseFloat(mapProperties.zoom).toFixed(2))
    } else {
      e.removeAttribute('data-map--settings-default-zoom-value')
    }
    e.setAttribute('data-map--settings-default-bearing-value', Math.round(mapProperties.bearing))
    if (mapProperties.center) {
      e.setAttribute('data-map--settings-default-center-value', JSON.stringify(mapProperties.center))
    } else {
      e.removeAttribute('data-map--settings-default-center-value')
    }
  })

}

function updateFeatureCount (ul, layer) {
  const layerElement = ul.closest('.layer-item')
  const count = layer.geojson.features.length
  layerElement.querySelector('.layer-feature-count').textContent = '(' + count + ')'
  layerElement.querySelector('.layer-empty-note')?.classList.toggle('hidden', count > 0)
}

// Shared by all feature lists and the layer list: after a drop into another list, the click lands in the target list
let dragging = false

// The fallback ghost ignores the pointer, so the element under it is the drop target.
// Only the header line of another geojson layer counts.
function dropHeaderAt (event, fromLayerElement) {
  const point = event?.changedTouches?.[0] || event
  if (point?.clientX === undefined) { return null }
  const header = document.elementFromPoint(point.clientX, point.clientY)?.closest('.layer-item-header')
  const layerElement = header?.closest('.layer-item[data-layer-type="geojson"]')
  return layerElement && layerElement !== fromLayerElement ? header : null
}

// Set from pointer moves, because Chrome keeps :hover frozen while a press that began on text is held
let dropHeader = null
function highlightDropHeader (header) {
  if (header === dropHeader) { return }
  dropHeader?.classList.remove('drop-target')
  header?.classList.add('drop-target')
  dropHeader = header
}

function moveFeatureToLayer (feature, fromUl, fromLayer, toUl, toLayer) {
  moveFeature(feature, toLayer.id)
  sendMessage('update_feature', { ...feature, layer_id: toLayer.id })
  updateFeatureCount(fromUl, fromLayer)
  updateFeatureCount(toUl, toLayer)
}

function renderLayerFeatures (layerElement, layer) {
  // a later initLayersModal() call detaches this element, then the build is obsolete
  if (!layerElement.isConnected) { return }
  const features = layer?.geojson?.features || []
  const ul = layerElement.querySelector('.layer-content ul')
  // List top-down: later features draw on top
  features.slice(0, 500).reverse().forEach(feature => {
    const listItem = document.createElement('li')
    listItem.classList.add('layer-feature-item')
    listItem.classList.add('flex-center')
    listItem.classList.add('align-items-center')
    listItem.setAttribute('data-feature-id', feature.id)
    listItem.setAttribute('data-controller', 'map--layers')
    listItem.setAttribute('data-action', 'click->map--layers#flyToLayerElement')

    if (window.gon.map_mode === 'rw' && layer.type === 'geojson') {
      const handle = document.createElement('span')
      handle.classList.add('feature-drag-handle', 'flex-center')
      handle.innerHTML = `<i class="bi bi-grip-vertical"></i>`
      listItem.appendChild(handle)
    }

    const icon = document.createElement('span')
    icon.classList.add('feature-icon')
    icon.classList.add('flex-center')
    icon.innerHTML = featureIcon(feature, { link: false })
    listItem.appendChild(icon)
    const name = document.createElement('span')
    name.classList.add('feature-name')
    name.textContent = (feature.properties.title || feature.properties.name || feature.properties.label || getFeatureTypeName(feature))
    listItem.appendChild(name)
    const courseId = window.gon.garmin_course_ids?.[feature.id]
    if (courseId) {
      const garmin = Object.assign(document.createElement('a'), {
        href: garminCourseUrl(courseId),
        target: '_blank',
        rel: 'noopener',
        title: window.__('Open course in Garmin Connect'),
        innerHTML: '<i class="bi bi-smartwatch"></i>'
      })
      // me-auto takes the free space that the name took before, the item centers its content
      garmin.classList.add('garmin-link', 'ms-2', 'me-auto', 'text-decoration-none')
      name.classList.add('flex-grow-0')
      Object.assign(garmin.dataset, { toggle: 'tooltip', bsTrigger: 'hover' })
      // the item flies to the feature on click
      garmin.addEventListener('click', e => e.stopPropagation())
      listItem.appendChild(garmin)
    }
    const link = document.createElement('a')
    link.setAttribute('href', '#')
    listItem.appendChild(link)
    ul.appendChild(listItem)
  })
  dom.initTooltips(ul)
  if (window.gon.map_mode === 'rw' && layer.type === 'geojson') {
    ul.classList.add('feature-drop-list')
    // Swallow the click that fires after a drop so reordering never selects a feature
    ul.addEventListener('click', e => {
      if (dragging) { e.stopPropagation(); e.preventDefault() }
    }, true)
    const onPointerMove = e => highlightDropHeader(dropHeaderAt(e, layerElement))
    // Loaded lazily so the lib is never fetched in read-only mode, where features can't be reordered
    import('sortablejs').then(({ default: Sortable }) => {
      Sortable.create(ul, {
        // A finger on the whole line would block scrolling the list, so touch drags by the handle and icon only
        handle: window.matchMedia('(pointer: coarse)').matches ? '.feature-drag-handle, .feature-icon' : undefined,
        // below this many pixels of movement, a press stays a click that flies to the feature
        fallbackTolerance: 3,
        group: 'features',
        animation: 150,
        // Use the JS fallback (pointer events) instead of native HTML5 DnD for
        // consistent touch + mouse behaviour and styling
        forceFallback: true,
        onStart: () => {
          dragging = true
          document.addEventListener('pointermove', onPointerMove)
        },
        onEnd: evt => {
          document.removeEventListener('pointermove', onPointerMove)
          highlightDropHeader(null)
          // reset after the post-drop click has been processed
          setTimeout(() => { dragging = false }, 0)
          const feature = layer.geojson.features.find(f => f.id === evt.item.dataset.featureId)

          // A drop on the name of a geojson layer, also a collapsed one
          const header = dropHeaderAt(evt.originalEvent, layerElement)
          const headerLayer = header && layers.find(l => l.id === header.closest('.layer-item').dataset.layerId)
          if (headerLayer) {
            const toUl = header.closest('.layer-item').querySelector('.layer-content ul')
            // moveFeature puts it on top of the layer, which lists first
            toUl.prepend(evt.item)
            moveFeatureToLayer(feature, evt.from, layer, toUl, headerLayer)
            // Without an order the server sorts by created_at, which a move does not change
            const order = headerLayer.geojson.features.map(f => f.id)
            // later layer updates send layer.toJSON(), which must not carry an old order
            headerLayer.applyFeatureOrder(order)
            sendMessage('update_layer', { id: headerLayer.id, feature_order: order })
            return
          }

          if (evt.from === evt.to && evt.oldIndex === evt.newIndex) { return }
          const toLayer = layers.find(l => l.id === evt.to.closest('.layer-item').dataset.layerId)
          if (evt.from !== evt.to) { moveFeatureToLayer(feature, evt.from, layer, evt.to, toLayer) }
          // The list is shown top-first, so reverse it back to draw order (bottom first)
          const orderedIds = Array.from(evt.to.querySelectorAll('li[data-feature-id]'))
            .map(li => li.getAttribute('data-feature-id'))
            .reverse()
          toLayer.applyFeatureOrder(orderedIds)
          toLayer.render()
          sendMessage('update_layer', { id: toLayer.id, feature_order: orderedIds })
        }
      })
    })
  }
}

// create the list of layers + features
export function initLayersModal () {
  // opening the modal builds it, so a closed one needs no update
  if (!document.querySelector('#layers-modal.show')) { return }
  functions.e('#layers', e => {
    // a rebuild would drop the text of a rename or query edit in progress
    if (e.querySelector('input:focus, textarea:focus')) { return }
    const expanded = new Set(Array.from(e.querySelectorAll('.layer-content:not(.hidden)'),
      c => c.closest('.layer-item').dataset.layerId))
    const scroller = e.closest('.inline-scroll')
    const scrollTop = scroller.scrollTop
    dom.initTooltips(e)
    e.innerHTML = ''
    const template = document.querySelector('#layer-item-template')
    const geojsonLayers = layers.filter(l => l.type === 'geojson')
    const sortable = window.gon.map_mode === 'rw' && layers.length > 1
    layers.forEach((layer, index) => {
      let features = layer?.geojson?.features || []
      const layerElement = template.cloneNode(true)
      layerElement.id = 'layer-list-' + layer.id
      layerElement.setAttribute('data-layer-id', layer.id)
      layerElement.setAttribute('data-layer-type', layer.type)
      const head = layerElement.querySelector('.layer-name')
      if (sortable) {
        const handle = document.createElement('span')
        handle.classList.add('layer-drag-handle', 'flex-center')
        handle.innerHTML = '<i class="bi bi-grip-vertical"></i>'
        layerElement.querySelector('.layer-item-header').prepend(handle)
        if (index > 0) { layerElement.querySelector('button.layer-move-up').classList.remove('hidden') }
        if (index < layers.length - 1) { layerElement.querySelector('button.layer-move-down').classList.remove('hidden') }
      }

      const layerName = layer.name || window.__('Layer elements')
      // Regex to match a leading emoji (covers most common emoji including compound ones)
      const emojiRegex = /^(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/u
      const match = layerName.match(emojiRegex)
      if (match) {
        head.innerHTML = functions.escapeHtml(layerName).replace(emojiRegex, `<span class='fst-normal'>$1</span>`)
      } else {
        head.textContent = layerName
      }

      // Don't show feature count for raster and indoor layers
      if (layer.type !== 'raster' && layer.type !== 'indoor') {
        const featureCount = document.createElement('span')
        featureCount.classList.add('small', 'layer-feature-count')
        featureCount.textContent = '(' + features.length + ')'
        head.parentNode.insertBefore(featureCount, head.nextSibling)
      }

      // Make raster and indoor layers non-expandable
      if (layer.type === 'raster' || layer.type === 'indoor') {
        const toggleLink = layerElement.querySelector('.link[data-action*="toggleLayerList"]')
        if (toggleLink) {
          toggleLink.style.cursor = 'default'
          toggleLink.removeAttribute('data-action')
          const caretIcon = toggleLink.querySelector('.bi-caret-right-fill')
          if (caretIcon) {
            caretIcon.classList.add('hidden')
          }
        }
      }

      e.appendChild(layerElement)
      // visibility toggle for all layers
      const visBtn = layerElement.querySelector('button.layer-visibility')
      visBtn.classList.remove('hidden')
      // Icon represents the STATE (eye = shown, eye-slash = hidden)
      if (layer.show === false) {
        visBtn.querySelector('i').classList.replace('bi-eye', 'bi-eye-slash')
        visBtn.setAttribute('title', window.__('Show layer'))
        layerElement.classList.add('layer-dimmed')
      } else {
        visBtn.querySelector('i').classList.replace('bi-eye-slash', 'bi-eye')
        visBtn.setAttribute('title', window.__('Hide layer'))
      }
      // With one geojson layer there is nothing to choose, and a hidden layer cannot be active
      if (layer.type === 'geojson' && window.gon.map_mode === 'rw' && geojsonLayers.length > 1 &&
        layer.show !== false) {
        if (layer === activeLayer()) {
          layerElement.classList.add('layer-item-active')
        } else {
          const icon = document.createElement('i')
          icon.classList.add('bi', 'bi-pencil', 'small')
          const pen = document.createElement('button')
          pen.type = 'button'
          pen.classList.add('btn', 'btn-link', 'p-0', 'me-2', 'text-reset', 'opacity-50', 'layer-active')
          pen.title = window.__('Add new features to this layer')
          pen.dataset.action = 'click->map--layers#activateLayer'
          pen.appendChild(icon)
          pen.dataset.toggle = 'tooltip'
          pen.dataset.bsTrigger = 'hover'
          head.parentNode.appendChild(pen)
        }
      }
      if (layer.type === 'geojson' && window.gon.map_mode === 'rw') {
        layerElement.querySelector('button.layer-rename').classList.remove('hidden')
      }

      // Show delete button for all layers except the last geojson layer
      if ((layer.type !== 'geojson' || geojsonLayers.length > 1) && window.gon.map_mode === "rw") {
        layerElement.querySelector('button.layer-delete').classList.remove('hidden')
      }

      // Show refresh button only for overpass and wikipedia layers that are visible
      if ((layer.type === 'overpass' || layer.type === 'wikipedia') && layer.show !== false) {
        layerElement.querySelector('button.layer-refresh').classList.remove('hidden')
      }
      if (layer.type === 'overpass') {
        if (window.gon.map_mode === "rw" && layer.show !== false) {
          layerElement.querySelector('button.layer-edit').classList.remove('hidden')
        }
      }
      if (layer.type === 'raster') {
        if (window.gon.map_mode === "rw" && layer.show !== false) {
          layerElement.querySelector('button.layer-edit').classList.remove('hidden')
        }
      }

      const dropdown = layerElement.querySelector('.layer-actions-dropdown')
      if (!dropdown.querySelector('.dropdown-item:not(.hidden)')) { dropdown.classList.add('hidden') }

      // build the feature lists after the modal painted, one task per layer
      setTimeout(() => renderLayerFeatures(layerElement, layer), 0)

      // expand layer items when there is only one layer
      if (layers.length === 1 || expanded.has(layer.id)) {
        layerElement.querySelector('.layer-content').classList.remove('hidden')
        layerElement.querySelector('.layer-item-header .link > i').classList.replace('bi-caret-right-fill', 'bi-caret-down-fill')
      }
      dom.initTooltips(layerElement)

      if (features.length === 0 && layer.type !== 'raster' && layer.type !== 'indoor') {
        const newNode = document.createElement('i')
        newNode.classList.add('ms-3', 'layer-empty-note')
        newNode.textContent = window.__('No elements in this layer')
        layerElement.querySelector('.layer-content').appendChild(newNode)
      }
    })
    if (sortable) { initLayerSorting(e) }
    // queued after the feature list tasks, so the lists have their height again
    setTimeout(() => { scroller.scrollTop = scrollTop }, 0)
  })
}

export function applyLayerOrder (order) {
  orderLayers(order)
  sortLayers()
  sendMessage('update_map', { layer_order: order })
}

// The list element stays across rebuilds, so it keeps its one Sortable. Without handles, as with
// one layer or in read-only mode, nothing can be dragged.
function initLayerSorting (list) {
  import('sortablejs').then(({ default: Sortable }) => {
    if (Sortable.get(list)) { return }
    // Swallow the click that fires after a drop, which would expand or collapse the layer
    list.addEventListener('click', e => {
      if (dragging) { e.stopPropagation(); e.preventDefault() }
    }, true)
    Sortable.create(list, {
      // A finger on the whole header would block scrolling the list, so touch drags by the grip only
      handle: window.matchMedia('(pointer: coarse)').matches
        ? '.layer-drag-handle' : '.layer-item-header:has(.layer-drag-handle)',
      filter: 'button, input, .dropdown-menu',
      preventOnFilter: false,
      // below this many pixels of movement, a press stays a click that expands the layer
      fallbackTolerance: 3,
      draggable: '.layer-item',
      group: 'layers',
      animation: 150,
      forceFallback: true,
      onStart: () => { dragging = true },
      onEnd: evt => {
        // reset after the post-drop click has been processed
        setTimeout(() => { dragging = false }, 0)
        if (evt.oldIndex === evt.newIndex) { return }
        applyLayerOrder(Array.from(list.querySelectorAll(':scope > .layer-item'), el => el.dataset.layerId))
      }
    })
  })
}

export function hideModals () {
  const wasOpen = document.querySelector('.modal-center.show')
  functions.e('.modal-center', e => { e.classList.remove('show') })
  if (!wasOpen) { return }
  // the ctrl buttons that toggle those modals must not stay highlighted
  functions.e('.maplibregl-ctrl-map, .maplibregl-ctrl-share, .maplibregl-ctrl-layers',
    e => { e.classList.remove('active') })
  // draw.modechange is a no-op when the mode did not change, so the select button
  // needs the highlight back here
  if (draw && (draw.getMode() === 'simple_select' || draw.getMode() === 'direct_select')) {
    functions.e('.maplibregl-ctrl-select', e => { e.classList.add('active') })
  }
}

export function resetControls () {
  if (draw) { unselect() }
  resetHighlightedFeature()
  // reset cursor
  functions.e('.maplibregl-canvas', e => { e.classList.remove('cursor-crosshair') })
  // reset ctrl buttons
  functions.e('.maplibregl-ctrl-btn, .mapbox-gl-draw_ctrl-draw-btn',
    e => { e.classList.remove('active') })
  // reset line submenu
  functions.e('.ctrl-line-menu', e => { e.classList.add('hidden') })
  // a manual height must not outlive the open modal
  functions.e('#feature-details-modal', e => { delete e.dataset.userSized })

  hideModals()
  // reset context menu
  hideContextMenu()
  // re-initialize tooltips for map controls
  dom.initTooltips()
}


export function initCtrlTooltips () {
  functions.e('.maplibregl-ctrl, .maplibregl-ctrl button', e => {
    e.setAttribute('data-toggle', 'tooltip')
    e.setAttribute('data-bs-trigger', 'hover')
  })
  dom.initTooltips()
}

// Controls are added hidden and faded in on map load. A mode switch adds them after
// load, where 'load' does not fire again, so they are revealed right away instead.
export function revealControls (selectors) {
  // map.loaded() goes false again while the edit styles load, so use the page marker
  if (document.querySelector('.map')?.getAttribute('data-map-loaded') === 'true') {
    dom.showElements(selectors)
    return
  }
  map.once('load', () => {
    selectors.forEach(selector => dom.animateElement(selector, 'fade-right', 500))
  })
}

export function initializeDefaultControls () {
  // Both mode paths call this, so a mode switch would add the controls a second time.
  // The flag lives on the map, so a new map starts over.
  if (map.mapforgeDefaultControls) { return }
  map.mapforgeDefaultControls = true

  initializeSearchControl()

  const nav = new maplibregl.NavigationControl({
    visualizePitch: true,
    showZoom: true,
    showCompass: true
  })
  map.addControl(nav)
  document.querySelector('.maplibregl-ctrl:has(button.maplibregl-ctrl-zoom-in)').classList.add('hidden')

  initializeGeoLocateControl()

  map.on('pitch', pitchCompassView)

  const scale = new maplibregl.ScaleControl({
    maxWidth: 100,
    unit: 'metric'
  })
  map.addControl(scale)
  scale.setUnit('metric')
  map.addControl(new ControlGroup([new ConnectionStatusControl()]), 'bottom-left')

  map.once('load', function (_e) {
    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost') {
      document.querySelector('button.maplibregl-ctrl-geolocate').setAttribute('disabled', '1')
      document.querySelector('button.maplibregl-ctrl-geolocate').setAttribute('data-bs-original-title', window.__('Location (https only)'))
    }
    dom.animateElement('.maplibregl-ctrl:has(button.maplibregl-ctrl-zoom-in)', 'fade-left', 500)
    dom.animateElement('.maplibregl-ctrl:has(button.maplibregl-ctrl-geolocate)', 'fade-left', 500)
  })

  map.on('online', (_e) => {
    functions.e('div:has(> button.maplibregl-ctrl-connection)', e => { e.classList.add('hidden') })
  })
  map.on('offline', (_e) => {
    functions.e('div:has(> button.maplibregl-ctrl-connection)', e => { e.classList.remove('hidden') })
  })

  map.on('pitchend', function (_e) {
    functions.e('#settings-modal', e => {
      e.setAttribute('data-map--settings-current-pitch-value', map.getPitch().toFixed(0))
    })
  })
  map.on('zoomend', function (_e) {
    functions.e('#settings-modal', e => {
      e.setAttribute('data-map--settings-current-zoom-value', map.getZoom().toFixed(2))
    })
  })
  map.on('rotate', function (_e) {
    functions.e('#settings-modal', e => {
      e.setAttribute('data-map--settings-current-bearing-value', map.getBearing().toFixed(0))
    })
  })
  map.on('moveend', function (_e) {
    functions.e('#settings-modal', e => {
      e.setAttribute('data-map--settings-current-center-value', JSON.stringify([map.getCenter().lng, map.getCenter().lat]))
    })
  })

  initializeFeatureTouchScroll()
}

let isDragging = false
let dragStartY, dragStartModalHeight, dragFromHeader
// Velocity tracking
let dragHistory = [] // stores { y, time } entries for velocity calculation
const SNAP_POINTS = [0, 25, 45, 75, 100] // close, down, middle, high, full (percent of viewport)
const VELOCITY_THRESHOLD = 0.4 // px/ms — above this, momentum takes over
const RUBBER_BAND_FACTOR = 0.3 // resistance when dragging past bounds

function initializeFeatureTouchScroll() {
  const modal = document.querySelector('#feature-details-modal')

  // the pattern menu is positioned 'fixed', a resized sheet leaves it hanging where the button was
  new ResizeObserver(() => {
    modal.querySelectorAll('[data-bs-toggle="dropdown"]').forEach(button => {
      window.bootstrap?.Dropdown.getInstance(button)?.hide()
    })
  }).observe(modal)

  functions.addEventListeners(modal, ['mousedown', 'touchstart', 'dragstart'], (event) => {
    if (!functions.isTouchDevice()) return
    if (event.target.tagName.toLowerCase() === 'em-emoji-picker') return

    // only enable bottom sheet behavior on small screens
    if (!functions.isBottomSheet()) return

    // Allow form elements to work normally
    if (dom.isInputElement(event.target)) return

    isDragging = true
    dragStartY = event.clientY || event.touches[0].clientY
    dragStartModalHeight = modal.offsetHeight
    // the header does not scroll, a drag on it always moves the sheet
    dragFromHeader = !!event.target.closest('.feature-modal-top')
    dragHistory = [{ y: dragStartY, time: Date.now() }]
    modal.style.cursor = 'move'
  })

  // Allow to drag up/down modal on touch devices
  // Simulating a native bottom sheet behavior with momentum
  functions.addEventListeners(modal, ['mousemove', 'touchmove', 'drag'], (event) => {
    if (!isDragging) { return }

    const dragY = event.clientY || event.touches[0].clientY
    const now = Date.now()
    // Keep last 5 touch points for velocity calculation
    dragHistory.push({ y: dragY, time: now })
    if (dragHistory.length > 5) dragHistory.shift()

    // y < 0 -> dragging up
    const y = dragY - dragStartY
    let newHeight = dragStartModalHeight - y
    const maxHeight = window.innerHeight - 16 // 1rem
    const minHeight = 0

    // Rubber-band effect at edges
    if (newHeight > maxHeight) {
      const overflow = newHeight - maxHeight
      newHeight = maxHeight + overflow * RUBBER_BAND_FACTOR
    } else if (newHeight < minHeight) {
      const overflow = minHeight - newHeight
      newHeight = minHeight - overflow * RUBBER_BAND_FACTOR
    }

    const sheetHeight = newHeight / window.innerHeight * 100
    // fade out to show modal auto close
    if (sheetHeight < 12) {
      modal.classList.add('modal-pull-fade')
    } else {
      modal.classList.remove('modal-pull-fade')
    }

    // When dragging down, at first scroll up, then lower modal
    if (y < 0 || dragFromHeader || modal.querySelector('.feature-modal-scroll').scrollTop === 0) {
      // the max-height of the content sized sheet would stop the drag
      modal.classList.remove('modal-pull-transition', 'modal-pull-min')
      modal.style.height = newHeight + 'px'
      // a tap also starts a drag, so only a real move counts as a manual resize
      if (Math.abs(newHeight - dragStartModalHeight) > 10) { modal.dataset.userSized = 'true' }
    } else {
      dragStartY = dragY
      dragStartModalHeight = modal.offsetHeight
      dragHistory = [{ y: dragY, time: now }]
    }

    // disable scrolling until modal is fully dragged up
    if (y < 0 && newHeight < maxHeight) {
      event.preventDefault()
    }
  })

  functions.addEventListeners(modal, ['mouseout', 'mouseup', 'touchend', 'mouseleave'], (_event) => {
    if (!isDragging) return
    isDragging = false
    modal.style.cursor = 'default'

    const currentHeight = modal.offsetHeight
    const currentPercent = currentHeight / window.innerHeight * 100

    // Calculate velocity from recent touch history (px/ms, positive = dragging up / growing)
    let velocity = 0
    if (dragHistory.length >= 2) {
      const recent = dragHistory[dragHistory.length - 1]
      const earlier = dragHistory[0]
      const dt = recent.time - earlier.time
      if (dt > 0) {
        // negative dragY change = dragging up = positive velocity (sheet growing)
        velocity = (earlier.y - recent.y) / dt
      }
    }

    // Determine target snap point
    let targetPercent
    const isFastFlick = Math.abs(velocity) > VELOCITY_THRESHOLD

    if (isFastFlick) {
      // Momentum: snap to next snap point in flick direction
      if (velocity > 0) {
        // Flicking up — find next snap point above current position
        targetPercent = SNAP_POINTS.find(s => s > currentPercent) || SNAP_POINTS[SNAP_POINTS.length - 1]
      } else {
        // Flicking down — find next snap point below current position
        targetPercent = [...SNAP_POINTS].reverse().find(s => s < currentPercent) || SNAP_POINTS[0]
      }
    } else {
      // No momentum: stay at current position (free positioning)
      if (currentPercent < 12) {
        targetPercent = 0 // close if dragged very low
      } else {
        targetPercent = null // no snap, keep current height
      }
    }

    modal.classList.remove('modal-pull-fade')

    if (targetPercent === null) {
      // Free position — just clean up, no animation needed
      modal.style.removeProperty('transition')
    } else {
      // Snap animation
      const distance = Math.abs(targetPercent - currentPercent)
      const duration = Math.min(0.45, Math.max(0.2, distance / 200))
      modal.style.transition = `height ${duration}s cubic-bezier(0.32, 0.72, 0, 1)`

      if (targetPercent === 0) {
        modal.style.height = '0px'
        setTimeout(() => {
          resetControls()
          modal.style.removeProperty('height')
          modal.style.removeProperty('transition')
        }, duration * 1000)
      } else if (targetPercent === 100) {
        modal.style.height = 'calc(100vh - 1rem)'
        setTimeout(() => { modal.style.removeProperty('transition') }, duration * 1000)
      } else {
        modal.style.height = targetPercent + 'vh'
        setTimeout(() => { modal.style.removeProperty('transition') }, duration * 1000)
      }
    }

    dragHistory = []
  })
}

// pitch compass view like map
function pitchCompassView() {
  const dot = document.querySelector('.maplibregl-user-location-dot')
  if (dot) {
    const pitch = map.getPitch()
    dot.style.setProperty('--view-pitch', `${pitch * 0.6}deg`)
  }
}

// Restore modals on back/forward buttons
window.addEventListener('popstate', (e) => {
  // the listener outlives the map page, the map controller nulls window.map on disconnect
  if (!window.map) { return }
  const state = e.state || {}
  const modalIdInState = state.modal || null
  if (modalIdInState === 'share') {
    document.querySelector('.maplibregl-ctrl-share').click()
  } else if (modalIdInState === 'settings') {
    document.querySelector('.maplibregl-ctrl-map').click()
  } else if (modalIdInState === 'layers') {
    document.querySelector('.maplibregl-ctrl-layers').click()
  } else {
    resetControls()
  }
})