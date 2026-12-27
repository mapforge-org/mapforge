import { ButtonControl } from 'maplibre/controls/button_control'
import { resetControls } from 'maplibre/controls/shared'
import { resetEditControls, shortcutSignal } from 'maplibre/controls/edit'
import { resetHighlightedFeature } from 'maplibre/feature'
import { changeMode, toggleDrawMode } from 'maplibre/edit'
import { routingEnabled } from 'maplibre/routing/openrouteservice'
import * as dom from 'helpers/dom'

let lineMenu

export class LineMenuControl extends ButtonControl {
  constructor () {
    super(`<button class="line-menu-btn mapbox-gl-draw_ctrl-draw-btn mapbox-gl-draw_line" type="button" title="${window.__('Select line draw mode')}" aria-label="${window.__('Select mode')}" aria-pressed="false" data-bs-placement="right"></button>`)
    this._container.onclick = function (e) {
    resetHighlightedFeature()
    resetControls()
    resetEditControls()
      if (lineMenu.classList.contains('hidden')) {
        e.currentTarget.querySelector('button').classList.add('active')
        lineMenu.classList.remove('hidden')
      } else {
        e.currentTarget.querySelector('button').classList.remove('active')
        changeMode('simple_select')
      }
    }
  }
}

export function addLineMenu() {
  lineMenu = document.createElement('div')
  document.querySelector('.maplibregl-ctrl-top-left').appendChild(lineMenu)
  lineMenu.classList.add('maplibregl-ctrl-group')
  lineMenu.classList.add('maplibregl-ctrl')
  lineMenu.classList.add('ctrl-line-menu')
  lineMenu.classList.add('hidden')
  addButton({ title: window.__('Draw line (l)'), key: 'l', mode: 'draw_line_string' })
  addButton({ title: window.__('Draw freehand (f)'), key: 'f', mode: 'draw_paint_mode', name: 'paint', icon: 'pencil-fill' })
  if (routingEnabled()) {
    addButton({ title: window.__('Calculate a walking route (w)'), key: 'w', mode: 'directions_foot', name: 'foot', icon: 'person-walking' })
    addButton({ title: window.__('Calculate a bike route (b)'), key: 'b', mode: 'directions_bike', name: 'bicycle', icon: 'bicycle' })
    addButton({ title: window.__('Calculate a car route (r)'), key: 'r', mode: 'directions_car', name: 'road', icon: 'car-front-fill' })
  }
}

// Without a name, the button keeps the line icon of the menu button
function addButton ({ title, key, mode, name, icon }) {
  const button = document.querySelector('.line-menu-btn').cloneNode(true)
  button.title = title
  if (name) {
    button.classList.replace('mapbox-gl-draw_line', `mapbox-gl-draw_${name}`)
    button.innerHTML = `<i class="bi bi-${icon}"></i>`
  }
  button.addEventListener('click', () => { toggleDrawMode(mode) })
  document.addEventListener('keydown', (e) => {
    // skip key event when typing in input field
    if (dom.isInputElement(e.target)) return
    if (e.key === key) { toggleDrawMode(mode) }
  }, { signal: shortcutSignal() })
  lineMenu.appendChild(button)
}
