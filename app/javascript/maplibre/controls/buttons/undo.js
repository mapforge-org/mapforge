import { ButtonControl } from 'maplibre/controls/button_control'
import { undo, redo } from 'maplibre/undo'

export class MapUndoControl extends ButtonControl {
  constructor () {
    super(`<button class="maplibregl-ctrl-btn maplibregl-ctrl-undo" type="button" title="${window.__('Undo last change')}" aria-label="${window.__('Undo last change')}" aria-pressed="false"><b><i class="bi bi-arrow-counterclockwise"></i></b></button>`)
    this._container.onclick = function (_e) {
      undo()
    }
  }
}

export class MapRedoControl extends ButtonControl {
  constructor () {
    super(`<button class="maplibregl-ctrl-btn maplibregl-ctrl-redo" type="button" title="${window.__('Redo last change')}" aria-label="${window.__('Redo last change')}" aria-pressed="false"><b><i class="fw-bold bi bi-arrow-clockwise "></i></b></button>`)
    this._container.onclick = function (_e) {
      redo()
    }
  }
}
