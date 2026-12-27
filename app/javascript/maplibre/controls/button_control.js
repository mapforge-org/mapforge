// Imports nothing, because the import cycle between the control modules would leave
// this class undefined while a subclass is evaluated.
export class ButtonControl {
  constructor (html) {
    this._container = document.createElement('div')
    this._container.innerHTML = html
  }

  onAdd (map) {
    map.getCanvas().appendChild(this._container)
    return this._container
  }

  onRemove () {
    this._container.remove()
  }
}
