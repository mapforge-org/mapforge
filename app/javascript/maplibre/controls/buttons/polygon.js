import { ButtonControl } from 'maplibre/controls/button_control'
import { toggleDrawMode } from 'maplibre/edit'
import * as dom from 'helpers/dom'
import { shortcutSignal } from 'maplibre/controls/edit'

export class PolygonControl extends ButtonControl {
  constructor () {
    super(`<button class="mapbox-gl-draw_ctrl-draw-btn mapbox-gl-draw_polygon" type="button" title="${window.__('Draw polygon (o)')}" aria-label="${window.__('Draw polygon')}" aria-pressed="false"></button>`)
    this._container.onclick = (_e) => { toggleDrawMode('draw_polygon') }
    document.addEventListener('keydown', (e) => {
      // skip key event when typing in input field
      if (dom.isInputElement(e.target)) return
      if (e.key === 'o') { toggleDrawMode('draw_polygon') }
    }, { signal: shortcutSignal() })
  }
}
