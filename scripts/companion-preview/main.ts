import { createActor, SimulatedClock } from 'xstate'
import { Cache } from '../../product/ui/assets/companion/vendor/three.module.js'
import { mount } from '../../product/ui/assets/companion/renderer.js'
import { chart, current, isNotice, labels, type Scene } from './statechart'
import { drawChart } from './graph'
import { caption, curve, el, phone, resize, travel } from './stage'

const reduced = matchMedia('(prefers-reduced-motion: reduce)')
document.documentElement.classList.toggle('file', location.protocol === 'file:')
const canvas = el('model') as HTMLCanvasElement
const stage = el('stage')
const preview = el('preview')
const clock = new SimulatedClock()
const actor = createActor(chart, { clock })
const graph = drawChart((next) =>
  actor.send({ type: 'select', scene: next, travel: canTravel() && !isNotice(scene) }),
)
let view = {
  width: 240,
  height: 280,
  pixelRatio: window.devicePixelRatio,
  visible: !document.hidden,
  reduced: reduced.matches,
  motion: 'thinking',
  take: 0,
  variant: '',
}
let renderer: ReturnType<typeof mount> | undefined
let size: Parameters<typeof resize>[1] = 'now'
let scene: Scene = 'thinking'
let ready = false,
  take = 0,
  waiting = false,
  moving = false,
  inFrame = true
let tick = 0,
  previous = 0,
  start = 0
let plot = (_elapsed: number) => {}
const enabled = () => ready && !view.reduced && view.visible
const canTravel = () => size !== 'detail' && ready && !view.reduced

function advance(time: number) {
  tick = 0
  if (!enabled()) return
  const dt = Math.min(50, Math.max(0, time - (previous || time)))
  previous = time
  clock.increment(dt)
  plot(clock.now() - start)
  if (enabled() && !tick) tick = requestAnimationFrame(advance)
}

function refresh() {
  const state = actor.getSnapshot()
  const next = current(state.value)
  const { running, paused } = state.context
  const newTake = state.context.take !== take
  const changed = newTake || next.waiting !== waiting || next.moving !== moving
  const visible = !paused && !document.hidden && inFrame
  const notice = isNotice(next.scene)
  const previousRect =
    newTake && canTravel() && notice !== isNotice(scene)
      ? el('figure').getBoundingClientRect()
      : null
  if (newTake) {
    el('figure')
      .getAnimations()
      .forEach((animation) => animation.cancel())
    const last = scene
    scene = next.scene
    view = { ...view, take: state.context.take, variant: notice ? '' : state.context.variant }
    el('trail').textContent =
      take && scene !== last ? labels[last] + ' → ' + labels[scene] : labels[scene]
    take = state.context.take
    preview.dataset.scene = scene
    resize(scene, size)
    graph(scene)
    stage.removeAttribute('data-risk-focus')
    if (scene === 'focus' && ready && !view.reduced && visible) {
      // Reset this one-shot only on a deliberate new entry, never on resume.
      void stage.offsetWidth
      stage.setAttribute('data-risk-focus', 'true')
    }
  }
  waiting = next.waiting
  moving = next.moving
  preview.toggleAttribute('data-waiting', waiting)
  preview.toggleAttribute('data-moving', moving)
  view = { ...view, motion: next.motion, visible }
  renderer?.update(view)
  if (changed) {
    caption(next, canvas.dataset.variant || (el('fallback').hidden ? view.variant : ''))
    if (!ready && el('fallback').hidden) el('status').textContent = '正在加载火火'
    if (previousRect) travel(previousRect, notice)
    start = clock.now()
    previous = 0
    if (!next.waiting) plot = curve(next, view.reduced || !el('fallback').hidden)
    el('dot').setAttribute('visibility', next.waiting ? 'hidden' : 'visible')
    plot(0)
  }
  for (const id of ['tour', 'compare']) {
    const selected = running && (id === 'compare') === notice
    const button = el(id) as HTMLButtonElement
    button.setAttribute('aria-pressed', String(selected))
    const [play, stop] = button.querySelectorAll('span')
    play.hidden = selected
    stop.hidden = !selected
    button.disabled = view.reduced || !ready
  }
  preview.toggleAttribute('data-paused', paused || view.reduced)
  el('playing').hidden = paused || view.reduced
  el('paused').hidden = !el('playing').hidden
  for (const id of ['pause', 'replay', 'turn'])
    (el(id) as HTMLButtonElement).disabled =
      !ready || (view.reduced && (id === 'turn' || (id === 'replay' && !canvas.dataset.variant)))
  for (const animation of stage.getAnimations({ subtree: true })) {
    if (!visible) animation.pause()
    else if (animation.playState === 'paused') animation.play()
  }
  if (enabled() && !tick) tick = requestAnimationFrame(advance)
  if (!enabled()) {
    cancelAnimationFrame(tick)
    tick = previous = 0
  }
}

phone.addEventListener('change', () => resize(scene, size))
for (const button of document.querySelectorAll<HTMLButtonElement>('[data-size]')) {
  button.onclick = () => {
    el('figure')
      .getAnimations()
      .forEach((animation) => animation.cancel())
    size = button.dataset.size as typeof size
    resize(scene, size)
  }
}
for (const id of ['tour', 'compare'] as const)
  el(id).onclick = () => {
    if (el(id).getAttribute('aria-pressed') === 'true') actor.send({ type: 'stop' })
    else if (id === 'compare') actor.send({ type: id, travel: canTravel() && !isNotice(scene) })
    else actor.send({ type: 'tour' })
  }
el('pause').onclick = () => {
  if (view.reduced) {
    view = { ...view, reduced: false }
    actor.send({ type: 'select', scene, keepVariant: true })
  } else actor.send({ type: actor.getSnapshot().context.paused ? 'resume' : 'pause' })
}
el('turn').onclick = () => {
  if (actor.getSnapshot().context.paused) actor.send({ type: 'resume' })
  renderer?.turn()
}
el('replay').onclick = () => actor.send({ type: 'select', scene })
el('close').onclick = () => actor.send({ type: 'close' })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stage.removeAttribute('data-risk-focus')
  refresh()
})
// A preview can stay in a conversation long after it has scrolled out of sight.
const observer = new IntersectionObserver(([entry]) => {
  if (inFrame === entry.isIntersecting) return
  inFrame = entry.isIntersecting
  if (!inFrame) stage.removeAttribute('data-risk-focus')
  refresh()
})
observer.observe(stage)
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && isNotice(scene)) actor.send({ type: 'close' })
})
reduced.addEventListener('change', () => {
  view = { ...view, reduced: reduced.matches }
  actor.send({ type: 'select', scene, keepVariant: true })
})
window.addEventListener('pagehide', (event) => {
  if (!event.persisted) {
    observer.disconnect()
    actor.stop()
    renderer?.dispose()
    cancelAnimationFrame(tick)
  }
})
actor.subscribe(refresh)
actor.start()

async function boot() {
  // Satisfy the product GLTFLoader directly from Three's binary file cache.
  const bytes = Uint8Array.from(atob(el('asset').textContent!), (c) => c.charCodeAt(0))
  const model = await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),
  ).arrayBuffer()
  Cache.enabled = true
  Cache.add('file:' + new URL('./huohuo-animated.glb', import.meta.url).href, model)
  renderer = mount(
    canvas,
    view,
    () => {
      ready = true
      preview.dataset.ready = 'true'
      if (scene === 'focus' && !view.reduced && !document.hidden)
        stage.setAttribute('data-risk-focus', 'true')
      caption(current(actor.getSnapshot().value), canvas.dataset.variant || '')
      refresh()
    },
    fallback,
  )
}

function fallback() {
  ready = false
  delete preview.dataset.ready
  el('fallback').hidden = false
  stage.removeAttribute('data-risk-focus')
  renderer?.dispose()
  renderer = undefined
  caption(current(actor.getSnapshot().value), '')
  el('beat').hidden = true
  refresh()
}
boot().catch(fallback)
