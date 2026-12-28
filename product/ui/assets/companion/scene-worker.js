import { mount } from './renderer.js'

// Preserve the same motion attributes on the accessible, on-page canvas.
const dataset = new Proxy(
  {},
  {
    set(target, key, value) {
      if (target[key] !== value) {
        target[key] = value
        self.postMessage({ type: 'attribute', key, value })
      }
      return true
    },
  },
)
let scene
self.onmessage = ({ data }) => {
  if (data.type === 'init') {
    scene = mount(
      data.canvas,
      data.view,
      (poster) => self.postMessage({ type: 'ready', poster }),
      () => self.postMessage({ type: 'failed' }),
      { dataset },
    )
  } else if (data.type === 'view') scene.update(data.view)
  else if (data.type === 'turn') scene.turn()
}
self.postMessage({ type: 'loaded' })
