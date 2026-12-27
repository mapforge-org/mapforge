import { ButtonControl } from 'maplibre/controls/button_control'
import { resetEditControls } from 'maplibre/controls/edit';
import { resetControls } from 'maplibre/controls/shared';

export class MapSelectControl extends ButtonControl {
  constructor () {
    super(`<button class="maplibregl-ctrl-btn maplibregl-ctrl-select" type="button" title="${window.__('Select mode')}" aria-label="${window.__('Select mode')}" aria-pressed="false"><b><i class="bi bi-hand-index"></i></b></button>`)
    this._container.onclick = function (e) {
      resetControls()
      resetEditControls()
      e.currentTarget.querySelector('button').classList.add('active')
    }
  }
}
