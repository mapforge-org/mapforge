import { ButtonControl } from 'maplibre/controls/button_control'
import { toggleDrawMode } from 'maplibre/edit'
import * as dom from 'helpers/dom'
import { shortcutSignal } from 'maplibre/controls/edit'

export class PointControl extends ButtonControl {
  constructor () {
    super(`<button class="mapbox-gl-draw_ctrl-draw-btn mapbox-gl-draw_point" type="button" title="${window.__('Draw point (p)')}" aria-label="${window.__('Draw point')}" aria-pressed="false"></button>`)
    
    this._container.onclick = (_e) => { toggleDrawMode('draw_point') }
    document.addEventListener('keydown', (e) => {
      // skip key event when typing in input field
      if (dom.isInputElement(e.target)) return
      if (e.key === 'p') { toggleDrawMode('draw_point') }
    }, { signal: shortcutSignal() })
  }
}
