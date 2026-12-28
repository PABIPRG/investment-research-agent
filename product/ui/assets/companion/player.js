// DOM lifecycle stays on the page. Both render paths use the same scene and clips.
export function mount(canvas, motion, onReady, onError) {
  let visible = true,
    disposed = false,
    worker,
    scene,
    started = false,
    renderer
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const observer = new ResizeObserver(update)
  observer.observe(canvas)
  reduced.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)

  function dispose() {
    if (disposed) return
    disposed = true
    observer.disconnect()
    reduced.removeEventListener('change', update)
    document.removeEventListener('visibilitychange', update)
    worker?.terminate()
    scene?.dispose()
  }
  function fail() {
    if (disposed) return
    dispose()
    onError()
  }
  function ready(blob) {
    if (disposed) return
    if (!blob) return onReady()
    const reader = new FileReader()
    reader.onloadend = () => {
      if (!disposed) onReady(reader.result || undefined)
    }
    reader.readAsDataURL(blob)
  }
  function update() {
    if (disposed) return
    const view = {
      width: canvas.parentElement.clientWidth,
      height: canvas.parentElement.clientHeight,
      pixelRatio: window.devicePixelRatio,
      visible: visible && !document.hidden,
      reduced: reduced.matches,
      motion,
    }
    if (!started) {
      if (!view.visible || !view.width || !view.height || !renderer) return
      try {
        if (worker) {
          const target = canvas.transferControlToOffscreen()
          worker.postMessage({ type: 'init', canvas: target, view }, [target])
        } else {
          scene = renderer.mount(canvas, view, ready, fail)
        }
        started = true
      } catch {
        fail()
      }
    } else if (worker) worker.postMessage({ type: 'view', view })
    else scene?.update(view)
  }

  async function onPage() {
    worker?.terminate()
    worker = undefined
    try {
      renderer = await import('./renderer.js')
      update()
    } catch {
      fail()
    }
  }
  if (typeof Worker === 'function' && typeof canvas.transferControlToOffscreen === 'function') {
    try {
      worker = new Worker(new URL('./scene-worker.js', import.meta.url), { type: 'module' })
      worker.onmessage = ({ data }) => {
        if (disposed) return
        if (data.type === 'loaded') {
          renderer = worker
          update()
        } else if (data.type === 'attribute') canvas.dataset[data.key] = data.value
        else if (data.type === 'ready') ready(data.poster)
        else if (data.type === 'failed') fail()
      }
      worker.onerror = (event) => {
        event.preventDefault()
        // An older browser can reject module workers before the canvas was transferred.
        if (!disposed && !started) void onPage()
        else fail()
      }
    } catch {
      void onPage()
    }
  } else void onPage()

  return {
    play(name) {
      motion = name
      update()
    },
    setVisible(value) {
      visible = value
      update()
    },
    turn() {
      if (disposed || !started) return
      if (worker) worker.postMessage({ type: 'turn' })
      else scene.turn()
    },
    dispose,
  }
}
