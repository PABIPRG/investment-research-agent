// Show the start of the detail, keeping the selected row on screen even
// while a preceding panel folds. Manual scrolling always takes precedence.
export function revealSourceRow(
  trigger: HTMLElement,
  top: number,
  depth: number,
  size?: Animation,
) {
  let parent = trigger.parentElement
  while (parent && !/^(auto|scroll)$/.test(getComputedStyle(parent).overflowY))
    parent = parent.parentElement
  if (!parent) return
  const view = parent
  const bounds = view.getBoundingClientRect()
  const available = bounds.bottom - trigger.offsetHeight - depth
  const target = Math.max(bounds.top + 8, Math.min(top, available))
  let frame = 0
  const events = ['wheel', 'touchstart', 'pointerdown', 'keydown']
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const event of events) document.removeEventListener(event, stop, true)
  }
  const follow = () => {
    if (!trigger.isConnected || size?.playState === 'idle') return stop()
    const progress = size?.effect?.getComputedTiming().progress ?? 1
    const desired = top + (target - top) * progress
    const delta = trigger.getBoundingClientRect().top - desired
    if (Math.abs(delta) >= 1) view.scrollTop += delta
    if (size?.playState === 'running') frame = requestAnimationFrame(follow)
    else stop()
  }
  if (size) {
    for (const event of events)
      document.addEventListener(event, stop, { capture: true, passive: true })
    frame = requestAnimationFrame(follow)
  } else follow()
  return stop
}
