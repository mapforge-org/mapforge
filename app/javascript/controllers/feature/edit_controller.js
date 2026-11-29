import { Controller } from '@hotwired/stimulus'
import { sendMessage } from 'channels/map_channel'
import * as dom from 'helpers/dom'
import * as functions from 'helpers/functions'
import { status } from 'helpers/status'
import { syncStepperValues } from 'helpers/stepper'
import { flyToFeature } from 'maplibre/animations'
import { draw, handleDelete } from 'maplibre/edit'
import { featureIcon, getFeatureTypeName, resetHighlightedFeature } from 'maplibre/feature'
import {
  backgroundMode, markerContentMode, markerMemory, syncBackground, syncDescShapeButtons,
  syncMarkerContent, syncFeatureOnclickUi, featureOnclickMode, syncShapeButtons
} from 'maplibre/feature/edit_ui'
import { confirmImageLocation, uploadImage, uploadImageToFeature } from 'maplibre/feature/image_upload'
import { hasKmMarkers } from 'maplibre/layers/geojson/km_markers'
import { applyFeatureUpdate, getFeature, getLayer, renderLayer } from 'maplibre/layers/layers'
import { SYMBOL_IN_FILL } from 'maplibre/styles/circle_image'
import { defaults, markerSizeOf } from 'maplibre/styles/defaults'
import { patternKeys } from 'maplibre/styles/pattern_image'
import { addUndoState } from 'maplibre/undo'

// one directory with an index.json per set, see public/icon-sets/README
const iconSets = [ 'pinhead', 'openmoji', 'fontawesome' ]
// The icons of these sets are white, so that they read well on the circle of a marker. On a
// page they need a background of their own, see the img rule in feature.css.
const whiteIconSets = [ 'pinhead', 'fontawesome' ]
// emoji-mart appends a custom set behind its own categories, and it sorts the shown
// categories by this list. A category that is missing here gets no tab, like 'flags'.
const categories = [ 'frequent', 'pinhead', 'people', 'nature', 'foods', 'places', 'openmoji',
  'fontawesome' ]
// emoji-mart has no merge option, so the emojis of these categories move into 'places' and
// share its tab. The tab keeps the car icon of emoji-mart.
const mergedCategories = [ 'activity', 'objects', 'symbols' ]
// px of an icon in the grid of the emoji picker
const PICKER_EMOJI_SIZE = 28
const isWhiteSymbol = symbol => whiteIconSets.some(set => functions.symbolUrl(symbol).includes(`/icon-sets/${set}/`))
// emoji-mart keeps its data across pickers and builds the search index of a custom emoji only
// once, on the object of the first picker. A later picker registers the objects that it gets,
// so a fresh fetch per open leaves every icon of the sets without an index after a reopen.
let iconSetIndexes = null
const loadIconSets = () => iconSetIndexes ||= Promise.all(iconSets.map(set =>
  fetch(`/icon-sets/${set}/index.json`).then(response => response.json())))
// the property that each mode of the marker content toggle owns, 'none' owns nothing
const MARKER_CONTENT = { symbol: 'marker-symbol', image: 'marker-image-url' }
// the same for the background toggle of a polygon, 'fill' owns nothing
const BACKGROUND = { image: 'fill-image-url', pattern: 'fill-pattern' }

export default class extends Controller {
  // https://stimulus.hotwired.dev/reference/values
  static values = {
    featureId: String,
    layerId: String
  }

  // emoji picker
  picker = null

  featureIdValueChanged(value) {
    if (value) {
      const layer = getLayer(value)
      if (layer) {
        this.layerIdValue = layer.id
      }
    }
  }

  delete_feature (e) {
    if (dom.isInputElement(e.target)) return // Don't trigger if typing in input

    const feature = this.getEditFeature()
    if (confirm(window.__('Really delete this %{type}?').replace('%{type}', getFeatureTypeName(feature)))) {
      handleDelete({ features: [feature] })
    }
  }

  update_feature_raw () {
    const feature = this.getEditFeature()
    document.querySelector('#feature-edit-raw .error').innerHTML = ''
    try {
      feature.properties = JSON.parse(document.querySelector('#feature-edit-raw textarea').value)
      renderLayer(this.layerIdValue, true)
      sendMessage('update_feature', feature)
    } catch (error) {
      console.error('Error updating feature:', error.message)
      status(window.__('Error updating %{type}').replace('%{type}', getFeatureTypeName(feature)), 'error')
      document.querySelector('#feature-edit-raw .error').innerHTML = error.message
    }
  }

  update_feature_geometry () {
    const feature = this.getEditFeature()
    document.querySelector('#feature-edit-raw-geometry .error').innerHTML = ''
    try {
      const newGeometry = JSON.parse(document.querySelector('#feature-edit-raw-geometry textarea').value)
      feature.geometry = newGeometry
      renderLayer(this.layerIdValue, true)
      sendMessage('update_feature', feature)
    } catch (error) {
      console.error('Error updating feature geometry:', error.message)
      status(window.__('Error updating %{type} geometry').replace('%{type}', getFeatureTypeName(feature)), 'error')
      document.querySelector('#feature-edit-raw-geometry .error').innerHTML = error.message
    }
  }

  // mobile only, the json textarea of the advanced tab is too small to edit comfortably otherwise
  toggleFullscreen (e) {
    const container = e.target.closest('.raw-json-editor')
    const icon = e.target.closest('button').querySelector('i')
    const fullscreen = container.classList.toggle('fullscreen')
    icon.classList.toggle('bi-fullscreen', !fullscreen)
    icon.classList.toggle('bi-fullscreen-exit', fullscreen)
    // the editor covers the modal, a half-pulled bottom sheet would still cut it off
    if (fullscreen) {
      const modal = this.element
      this.application.getControllerForElementAndIdentifier(modal, 'feature--modal')?.pullUpModal(modal)
      // inset: 0 anchors the editor at the top of the scrolled content, not at the visible area
      modal.querySelector('.feature-modal-scroll').scrollTo(0, 0)
    } else {
      container.scrollIntoView({ block: 'nearest' })
    }
  }

  updateTitle () {
    const feature = this.getEditFeature()
    const title = document.querySelector('#feature-title-input input').value
    feature.properties.title = title
    if (document.querySelector('#feature-show-title-on-map')?.checked) {
      feature.properties.label = title
    }
    // the map shows the title of a hovered point, see 'text-layer-front' in styles.js
    this.renderFeature()
    document.querySelector('#feature-title').textContent = title
    functions.debounce(() => { this.saveFeature() }, 'title')
  }

  updateShowTitleOnMap () {
    const feature = this.getEditFeature()
    const isEnabled = document.querySelector('#feature-show-title-on-map').checked
    if (isEnabled) {
      feature.properties.label = feature.properties.title || ''
    } else {
      delete feature.properties.label
    }
    this.renderFeature()
    functions.debounce(() => { this.saveFeature() }, 'show-title-on-map', 1000)
  }

  // Generic helper: read input, set feature property + draw property, re-render
  updateDrawProperty (inputSelector, propertyName, { displaySelector, displayFormat, valueTransform, useChecked, renderOptions } = {}) {
    const feature = this.getEditFeature()
    let value = useChecked
      ? document.querySelector(inputSelector).checked
      : document.querySelector(inputSelector).value
    if (valueTransform) value = valueTransform(value)
    if (displaySelector) {
      document.querySelector(displaySelector).textContent = displayFormat ? displayFormat(value) : value
    }
    feature.properties[propertyName] = value
    // Only update draw if feature is in draw (i.e., geometry editing is active).
    // setFeatureProperty already syncs the draw overlay, so no resetDraw needed here.
    if (draw && draw.get(this.featureIdValue)) {
      draw.setFeatureProperty(this.featureIdValue, propertyName, value)
    }
    this.renderFeature(renderOptions)
    syncStepperValues()
  }

  // called as preview on slider change
  updatePointSize () {
    this.updateDrawProperty('#point-size', 'marker-size', { displaySelector: '#point-size-val' })
  }

  // called by the items of both dropdowns and by the url input
  updateFeatureOnclick (e) {
    const feature = this.getEditFeature()
    const props = feature.properties
    const { featureOnclickMode: mode, featureId } = e.currentTarget.dataset
    // a new mode starts without a target, a url is no feature id and the other way round
    if (mode && mode !== featureOnclickMode(feature)) {
      delete props['onclick-target']
      if (mode === 'details') {
        delete props.onclick
      } else {
        props.onclick = mode === 'none' ? false : mode
      }
    }
    if (featureId) { props['onclick-target'] = featureId }
    const link = e.currentTarget.id === 'feature-onclick-link'
    if (link) {
      const url = e.currentTarget.value.trim()
      if (url) {
        props['onclick-target'] = url
      } else {
        delete props['onclick-target']
      }
    }
    syncFeatureOnclickUi(feature)
    // view mode clicks read the rendered properties, and the server echo of the save
    // matches the already changed feature, so it does not refresh them
    this.renderFeature()
    if (link) {
      functions.debounce(() => { this.saveFeature() }, 'feature-onclick-link')
    } else {
      this.saveFeature()
    }
  }

  updateMarkerScaling () {
    this.updateDrawProperty('#marker-scaling', 'marker-scaling', { useChecked: true })
  }

  updateLineWidth () {
    this.updateDrawProperty('#line-width', 'stroke-width', { displaySelector: '#line-width-val' })
  }

  updateOutLineWidth () {
    this.updateDrawProperty('#outline-width', 'stroke-width', { displaySelector: '#outline-width-val' })
  }

  updateFillExtrusionHeight () {
    this.updateDrawProperty('#fill-extrusion-height', 'fill-extrusion-height', {
      displaySelector: '#fill-extrusion-height-val', displayFormat: v => v + 'm', valueTransform: Number
    })
  }

  updateOpacity () {
    this.updateDrawProperty('#opacity', 'fill-opacity', {
      valueTransform: v => v / 10, displaySelector: '#opacity-val', displayFormat: v => v * 100 + '%'
    })
  }

  // km markers are drawn in the line's stroke color, so they have to be rebuilt with it
  updateStrokeColor () {
    const feature = this.getEditFeature()
    this.updateDrawProperty('#stroke-color', 'stroke', {
      renderOptions: { refreshKmMarkers: hasKmMarkers(feature) }
    })
  }

  updateStrokeColorMode () {
    const feature = this.getEditFeature()
    const mode = document.querySelector('#stroke-color-mode').value
    if (mode) {
      feature.properties['show-route-extras'] = mode
    } else {
      delete feature.properties['show-route-extras']
    }
    document.querySelector('#stroke-color').classList.toggle('hidden', !!mode)
    // Toggling route-extras on/off adds/removes its companion segments.
    this.renderFeature({ refreshRouteExtras: true })
  }

  // only the owner's own change of the checkbox passes ownerInput
  updateStrokeColorTransparent (ownerInput) {
    const feature = this.getEditFeature()
    if (ownerInput) { markerMemory.get(this.featureIdValue)?.autoTransparent?.delete('stroke') }
    let color
    if (document.querySelector('#stroke-color-transparent').checked) {
      color = 'transparent'
      document.querySelector('#stroke-color').setAttribute('disabled', 'true')
    } else {
      // the disabled input still holds the color from before it turned transparent
      color = document.querySelector('#stroke-color').value
      document.querySelector('#stroke-color').removeAttribute('disabled')
    }
    feature.properties.stroke = color
    this.renderFeature({ refreshKmMarkers: hasKmMarkers(feature) })
  }

  updateFillColor () {
    const feature = this.getEditFeature()
    const color = document.querySelector('#fill-color').value
    if (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon') { feature.properties.fill = color }
    if (feature.geometry.type === 'Point') { feature.properties['marker-color'] = color }
    this.renderFeature()
  }

  // only the owner's own change of the checkbox passes ownerInput
  updateFillColorTransparent (ownerInput) {
    const feature = this.getEditFeature()
    if (ownerInput) { markerMemory.get(this.featureIdValue)?.autoTransparent?.delete('marker-color') }
    let color
    if (document.querySelector('#fill-color-transparent').checked) {
      color = 'transparent'
      document.querySelector('#fill-color').setAttribute('disabled', 'true')
    } else {
      color = document.querySelector('#fill-color').value
      document.querySelector('#fill-color').removeAttribute('disabled')
    }
    if (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon') { feature.properties.fill = color }
    if (feature.geometry.type === 'Point') { feature.properties['marker-color'] = color }
    this.renderFeature()
  }

  updateShowKmMarkers () {
    const feature = this.getEditFeature()
    if (document.querySelector('#show-km-markers').checked) {
      feature.properties['show-km-markers'] = true
      // feature.properties['stroke-image-url'] = "/icons/direction-arrow.png"
    } else {
      delete feature.properties['show-km-markers']
      delete feature.properties['stroke-image-url']
    }
    // Toggling km-markers on/off adds/removes their companion icons.
    this.renderFeature({ refreshKmMarkers: true })
  }

  updateDescShape (e) {
    const feature = this.getEditFeature()
    const shape = e.currentTarget.dataset.descShape
    if (shape === 'none') { delete feature.properties['show-desc'] } else { feature.properties['show-desc'] = shape }
    syncDescShapeButtons(feature)
    this.renderFeature()
    this.saveFeature()
  }

  updateShape (e) {
    const feature = this.getEditFeature()
    const shape = e.currentTarget.dataset.shape
    if (shape === 'circle') { delete feature.properties['marker-shape'] } else { feature.properties['marker-shape'] = shape }
    if (draw && draw.get(this.featureIdValue)) {
      draw.setFeatureProperty(this.featureIdValue, 'marker-shape', feature.properties['marker-shape'] || null)
    }
    // A shape is the marker itself. A symbol before it can have turned the colors transparent
    // (see updateMarkerSymbol), the owner's own transparency stays.
    if (feature.properties['marker-shape']) { this.showMarkerCircle(feature) }
    syncShapeButtons(feature)
    this.syncPointSizeDefault()
    // the draw overlay keeps its own copy of the properties, a delete does not reach it
    this.renderFeature({ resetDraw: true })
    this.saveFeature()
  }

  // The toggle keeps the value it steps away from, so that it returns on the way back. A click
  // on the mode that is already on opens its picker again, the button is the only way in.
  updateMarkerContent (e) {
    const mode = e.currentTarget.dataset.content
    const feature = this.getEditFeature()
    if (mode === markerContentMode(feature)) { return this.pickMarkerContent(mode, e) }

    this.addUndo()
    const memory = markerMemory.get(this.featureIdValue) || {}
    markerMemory.set(this.featureIdValue, memory)
    Object.values(MARKER_CONTENT).forEach(property => {
      if (feature.properties[property]) { memory[property] = feature.properties[property] }
      delete feature.properties[property]
    })
    const restored = memory[MARKER_CONTENT[mode]]
    if (restored) { feature.properties[MARKER_CONTENT[mode]] = restored }

    if (mode === 'image' && restored) {
      this.hideMarkerCircle(feature)
    } else if (mode === 'symbol' && restored) {
      this.syncSymbolColors(feature)
    } else {
      this.showMarkerCircle(feature)
    }
    this.syncMarkerPreviews(feature)
    this.syncPointSizeDefault()
    // the draw overlay keeps its own copy of the properties, a delete does not reach it
    this.renderFeature({ resetDraw: true })
    this.saveFeature()
    if (!restored) { this.pickMarkerContent(mode, e) }
  }

  pickMarkerContent (mode, event) {
    if (mode === 'symbol') { this.openEmojiPicker(event) }
    // the input keeps its last file, and picking that same file again fires no change event
    if (mode === 'image') { functions.e('#marker-image', e => { e.value = ''; e.click() }) }
  }

  // An image covers the circle of the marker, so its colors step back (see uploadImageToFeature)
  hideMarkerCircle (feature) {
    this.markAutoTransparent(feature, 'marker-color', 'stroke')
    feature.properties.stroke = 'transparent'
    feature.properties['marker-color'] = 'transparent'
    document.querySelector('#stroke-color').setAttribute('disabled', 'true')
    document.querySelector('#stroke-color-transparent').checked = true
    document.querySelector('#fill-color').setAttribute('disabled', 'true')
    document.querySelector('#fill-color-transparent').checked = true
  }

  // Picking a symbol or an image can turn the colors transparent (see syncSymbolColors).
  // Without either of them the point would render as nothing, so it gets those colors back.
  // A transparency that the owner chose stays.
  // ponytail: the memory is per page load, after a reload an auto transparency counts as chosen
  showMarkerCircle (feature, properties = ['marker-color', 'stroke']) {
    const auto = markerMemory.get(this.featureIdValue)?.autoTransparent || new Set()
    if (properties.includes('marker-color') && auto.delete('marker-color') &&
      feature.properties['marker-color'] === 'transparent') {
      document.querySelector('#fill-color-transparent').checked = false
      this.updateFillColorTransparent()
    }
    if (properties.includes('stroke') && auto.delete('stroke') && feature.properties.stroke === 'transparent') {
      document.querySelector('#stroke-color-transparent').checked = false
      this.updateStrokeColorTransparent()
    }
  }

  // Records the colors that the editor makes transparent, so that showMarkerCircle can undo
  // them. A color that is already transparent was the owner's choice and is not recorded.
  markAutoTransparent (feature, ...properties) {
    const memory = markerMemory.get(this.featureIdValue) || {}
    markerMemory.set(this.featureIdValue, memory)
    memory.autoTransparent ||= new Set()
    properties.filter(p => feature.properties[p] !== 'transparent').forEach(p => memory.autoTransparent.add(p))
  }

  syncSymbolColors (feature) {
    const symbol = feature.properties['marker-symbol']
    // An emoji reads better without the default circle behind it, but only while the user
    // has picked no colors of their own.
    if (symbol && !isWhiteSymbol(symbol) && !feature.properties['marker-shape'] &&
      !feature.properties['marker-color'] && !feature.properties.stroke) {
      this.markAutoTransparent(feature, 'marker-color', 'stroke')
      document.querySelector('#fill-color-transparent').checked = true
      document.querySelector('#stroke-color-transparent').checked = true
      this.updateFillColorTransparent()
      this.updateStrokeColorTransparent()
    } else if (symbol && isWhiteSymbol(symbol)) {
      // a white icon is invisible without the circle, an emoji before it can have removed it
      this.showMarkerCircle(feature, ['marker-color'])
    }
  }

  syncMarkerPreviews (feature) {
    syncMarkerContent(feature)
    functions.e('.feature-symbol', e => { e.innerHTML = featureIcon(feature, { lazy: false }) })
  }

  updateMarkerSymbol () {
    const feature = this.getEditFeature()
    let symbol = document.querySelector('#marker-symbol').value
    // strip variation selector (emoji) U+FE0F to match icon file names. The path of an icon
    // set keeps it, the index of the set already names the file that exists.
    if (!symbol.includes('/')) { symbol = symbol.replace(/\uFE0F/g, '') }
    feature.properties['marker-symbol'] = symbol
    // draw layer feature properties aren't getting updated by draw.set()
    // Only update draw if feature is in draw (i.e., geometry editing is active)
    if (draw && draw.get(this.featureIdValue)) {
      draw.setFeatureProperty(this.featureIdValue, 'marker-symbol', symbol)
    }
    this.syncSymbolColors(feature)
    this.syncMarkerPreviews(feature)
    this.syncPointSizeDefault()
    this.renderFeature()
  }

  // A point without a numeric marker-size renders at the default for its symbol or image, or a
  // named size scales that default, so the slider must follow when the symbol or the image changes.
  syncPointSizeDefault () {
    const feature = this.getEditFeature()
    if (Number(feature.properties['marker-size'])) { return }
    const size = markerSizeOf(feature)
    document.querySelector('#point-size').value = size
    document.querySelector('#point-size-val').textContent = size
    syncStepperValues()
  }

  async updateMarkerImage () {
    const feature = this.getEditFeature()
    const image = document.querySelector('#marker-image').files[0]
    const imageLocation = await confirmImageLocation(image)

    uploadImageToFeature(image, feature)
      .then(data => {
        // Only update draw if feature is in draw (i.e., geometry editing is active)
        if (draw && draw.get(this.featureIdValue)) {
          draw.setFeatureProperty(this.featureIdValue, 'marker-image-url', data.icon)
        }
        this.hideMarkerCircle(feature)
        this.syncMarkerPreviews(feature)
        this.syncPointSizeDefault()
        if (imageLocation) {
          feature.geometry.coordinates = imageLocation
          flyToFeature(feature)
        }
        this.renderFeature()
        this.saveFeature()
      })
  }

  // The toggle keeps the value it steps away from, so that it returns on the way back, and the
  // 'Fill' mode is what removes an image or a pattern. A click on the mode that is already on
  // opens its picker again, the button is the only way in.
  updateBackground (e) {
    const mode = e.currentTarget.dataset.background
    const feature = this.getEditFeature()
    if (mode === backgroundMode(feature)) { return this.pickBackground(mode) }

    this.addUndo()
    const memory = markerMemory.get(this.featureIdValue) || {}
    markerMemory.set(this.featureIdValue, memory)
    Object.values(BACKGROUND).forEach(property => {
      if (feature.properties[property]) { memory[property] = feature.properties[property] }
      delete feature.properties[property]
    })
    // a pattern needs no upload, so the first one is on right away and the menu only changes it
    const restored = memory[BACKGROUND[mode]] || (mode === 'pattern' ? patternKeys[0] : null)
    if (restored) { feature.properties[BACKGROUND[mode]] = restored }

    // An image covers the fill, so it steps back. Off that button the owner keeps the fill
    // as it is, because only they know whether the transparent fill was their choice.
    if (mode === 'image' && restored) { this.setFillTransparent() }
    syncBackground(feature)
    this.renderFeature()
    this.saveFeature()
    if (!restored) { this.pickBackground(mode) }
  }

  // the pattern menu opens on its own, the button carries data-bs-toggle
  pickBackground (mode) {
    // the input keeps its last file, and picking that same file again fires no change event
    if (mode === 'image') { functions.e('#fill-image', e => { e.value = ''; e.click() }) }
  }

  updateFillPattern (e) {
    const feature = this.getEditFeature()
    this.addUndo()
    feature.properties['fill-pattern'] = e.currentTarget.dataset.pattern
    syncBackground(feature)
    this.renderFeature()
    this.saveFeature()
  }

  // The image of a polygon is pinned to its corners and covers its fill (see image_overlays.js),
  // so the fill steps back. uploadImageToFeature is the marker path, it writes other properties.
  async updateFillImage () {
    const feature = this.getEditFeature()
    const image = document.querySelector('#fill-image').files[0]
    // the full image, not the 150px icon with its round white border
    const data = await uploadImage(image)
    feature.properties['fill-image-url'] = data.image
    this.setFillTransparent()
    // a background image starts opaque, the slider fades it from there
    document.querySelector('#opacity').value = 10
    this.updateOpacity()
    syncBackground(feature)
    this.saveFeature()
  }

  // The fill steps back behind an image. Nothing turns it on again, because only the owner
  // knows whether a transparent fill is what they want.
  setFillTransparent () {
    const feature = this.getEditFeature()
    if (feature.properties.fill === 'transparent') { return }
    document.querySelector('#fill-color-transparent').checked = true
    this.updateFillColorTransparent()
  }

  // https://github.com/missive/emoji-mart
  // openedBy is the click that asks for the picker, see onClickOutside
  async openEmojiPicker(openedBy) {
    // Dynamically import emoji-mart + its data
    const { Picker } = await import('emoji-mart')
    const data = async () => {
      const response = await fetch(
        '/icon-sets/noto/emoji-mart-data.json',
      )
      const json = await response.json()
      const places = json.categories.find(category => category.id === 'places')
      json.categories.filter(category => mergedCategories.includes(category.id))
        .forEach(category => places.emojis.push(...category.emojis))
      json.categories = json.categories.filter(category => !mergedCategories.includes(category.id))
      return json
    }
    // Each icon set is one more category tab, see public/icon-sets
    const custom = await loadIconSets()
    const onEmojiSelect = (emoji) => {
      // console.log('Emoji selected:', emoji)
      // an icon of a set has no native character, it carries the path of its image
      document.querySelector('#marker-symbol').value = emoji.native || emoji.src
      this.updateMarkerSymbol()
      this.addUndo()
      this.saveFeature()
      //this.picker.remove()
      document.querySelector('em-emoji-picker').remove()
    }
    // The picker adds its own click handler on document, and a picker that mounts fast enough
    // catches the very click that opened it and closes again. Chrome mounts it after that
    // click (the dynamic import defers), so the guard below only covers other engines.
    const onClickOutside = (event) => {
      if (event === openedBy) { return }
      document.querySelector('em-emoji-picker')?.remove()
    }

    const pickerOptions = {
      data: data,
      custom: custom,
      categories: categories,
      onEmojiSelect: onEmojiSelect,
      onClickOutside: onClickOutside,
      dynamicWidth: true,
      // dynamicWidth fits floor(pickerWidth / emojiButtonSize) icons in a row, and the modal
      // is 25rem wide, so 38 gives 10 per row. The icon fills more of its button than the
      // emoji-mart default of 24 of 36, which leaves 2px between two white icon circles.
      emojiButtonSize: 38,
      emojiSize: PICKER_EMOJI_SIZE,
      noCountryFlags: true, // TODO country flags don't work right now
      set: 'native', // default is native icons (they don't match the map icons)
      theme: 'light',
      skinTonePosition: 'none',
    }
    // emoji-mart marks a removed <em-emoji-picker> as disconnected for good: it drops its
    // observers and renders nothing on re-insert. Build a fresh element on every open.
    functions.e('em-emoji-picker', e => { e.remove() })
    this.iconObserver?.disconnect()
    this.iconObserver = null
    this.picker = new Picker(pickerOptions)
    // adding <em-emoji-picker> element
    const editUi = document.querySelector('#feature-edit-ui')
    editUi.prepend(this.picker)
    // the picker covers the edit ui down to the bottom edge of the modal, so that the tab
    // buttons above it stay clickable. Only the layout knows where those buttons end. A few
    // px down, so that the underline of the open tab stays visible above the picker
    this.picker.style.top = `${editUi.offsetTop + 4}px`
    this.stylePicker(custom)
    this.lazyLoadIcons()
    this.keepPreview()
  }

  // Moving the pointer from one emoji to the next clears the preview in between, so the block
  // collapses and pops back on every step. The clear waits, the next hover cancels it.
  keepPreview () {
    // the picker assigns its inner component only once its async render ran
    Object.defineProperty(this.picker, 'component', {
      configurable: true,
      set (component) {
        Object.defineProperty(this, 'component', { value: component, writable: true, configurable: true })
        const showEmoji = component.handleEmojiOver.bind(component)
        let clear
        component.handleEmojiOver = pos => {
          clearTimeout(clear)
          if (pos) { showEmoji(pos) } else { clear = setTimeout(showEmoji, 200) }
        }
      }
    })
  }

  // A white icon is invisible on the white background of the picker, so it gets the circle of a
  // point in the default color of the basemap. The tab of a set has no circle: its icon, white or
  // colored, becomes a mask over the text color, like the svg icons of the emoji categories. The picker keeps its
  // markup in a shadow root, so the rule cannot come from the stylesheet of the page.
  stylePicker (sets) {
    const root = this.picker.shadowRoot
    if (!root || root.querySelector('#white-icons')) { return }
    const style = document.createElement('style')
    style.id = 'white-icons'
    // The circle fills the box of the image, and the padding keeps the icon at the same share of
    // the circle as on the map, with its corners inside the circle. The circle is a gradient,
    // because a border-radius clips the image to a circle inside the padding. A padding in em would not
    // work: the font size of the category tabs and of the preview differs from their icon size.
    const padding = size => `calc(${(1 - SYMBOL_IN_FILL) / 2} * ${size})`
    const white = context => whiteIconSets.map(set => `${context} img[src*="/icon-sets/${set}/"]`).join(', ')
    style.textContent = `
      ${white('')} {
        background: radial-gradient(circle closest-side, ${defaults.featureColor} 97%, transparent);
        padding: ${padding(`${PICKER_EMOJI_SIZE}px`)};
      }
      ${white('#preview')} { padding: ${padding('1.5rem')}; }
      #nav img[src*="/icon-sets/"] {
        background: currentColor;
        padding: 0;
        object-position: -9999px 0;
        mask: center / contain no-repeat;
      }
      ${sets.map(set => `#nav img[src="${set.icon.src}"] { mask-image: url("${set.icon.src}"); }`).join('\n')}`
    root.appendChild(style)

    const previewStyle = document.createElement('style')
    previewStyle.id = 'small-preview'
    previewStyle.textContent = `
      #preview:has(.preview-placeholder) { padding: 4px 12px; }
      #preview:has(.preview-placeholder) > div > div:first-child { display: none; }
      #preview > div > div:first-child { height: 1.5rem !important; }
      #preview .emoji-mart-emoji > span { font-size: 1.5rem !important; }
      #preview .emoji-mart-emoji > img { max-width: 1.5rem !important; max-height: 1.5rem !important; }
      .scroll { padding-right: var(--padding); }
      /* emoji-mart paints its own blue, the tab of the active category takes the blue of an
         active map control button. The property crosses the shadow boundary. */
      #nav .bar { background-color: var(--ctrl-button-color); }
      #nav button[aria-selected] { color: var(--ctrl-button-color); }
    `
    root.appendChild(previewStyle)
  }

  // The picker renders the rows of all its categories at once, so every icon of every set
  // would load on open, thousands of requests. An icon keeps its url in a data attribute
  // until it scrolls into view.
  lazyLoadIcons () {
    const root = this.picker.shadowRoot
    if (!root || this.iconObserver) { return }
    const load = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) { return }
      entry.target.src = entry.target.dataset.src
      load.unobserve(entry.target)
    }), { rootMargin: '300px' })

    // Only the grid holds that many icons. A deferred icon shows its alt text until it loads,
    // so the preview and the nav keep their src and stay quiet.
    const defer = () => root.querySelectorAll('.scroll img:not([data-src])').forEach(img => {
      img.dataset.src = img.getAttribute('src')
      img.removeAttribute('src')
      load.observe(img)
    })
    this.iconObserver = new MutationObserver(defer)
    this.iconObserver.observe(root, { subtree: true, childList: true })
    defer()
  }

  saveFeature () {
    const feature = this.getEditFeature()
    // status('Saving feature \'' + feature.properties.title + '\'')
    // send shallow copy of feature to avoid changes during send
    sendMessage('update_feature', { ...feature })
  }

  // 'input' fires on every step of a slider drag, a color pick or a keystroke. One edit of a
  // control is one undo step, which ends when the control fires 'change'.
  addUndo(event) {
    if (event?.type === 'input') {
      const control = event.currentTarget
      if (this.undoEdit?.control === control && this.undoEdit.featureId === this.featureIdValue) { return }
      this.undoEdit = { control, featureId: this.featureIdValue }
      control.addEventListener('change', () => { this.undoEdit = null }, { once: true })
    }
    addUndoState('Feature property update', this.getEditFeature())
  }

  getEditFeature () {
    const feature = getFeature(this.featureIdValue)
    // The feature can vanish under an open modal: another session deleted it, or a reload
    // dropped it because it never reached the server. Close the modal instead of letting
    // every handler dereference null on each keystroke.
    if (!feature) {
      resetHighlightedFeature()
      status(window.__('This feature no longer exists'), 'error')
      throw new Error(`Feature ${this.featureIdValue} no longer exists`)
    }
    return feature
  }

  // Apply the edited feature to the map with a fast surgical single-feature update (no full
  // re-render). Most property edits pass no options and skip the (expensive) companion
  // rebuilds; toggles and stroke color pass { refreshRouteExtras } / { refreshKmMarkers }.
  // See applyFeatureUpdate.
  renderFeature (options = {}) {
    applyFeatureUpdate(this.getEditFeature(), options)
  }
}
