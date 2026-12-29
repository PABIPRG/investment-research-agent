/** Reminder gestures finish once. Ordinary poses keep looping. */
export function configureAction(action, name, canvas, once, repeat) {
  const knocking = name === 'gentle_knock'
  const single = knocking || name === 'discovery' || name === 'cautious'
  action.setLoop(single ? once : repeat, single ? 1 : Infinity)
  action.clampWhenFinished = single
  if (knocking) canvas.dataset.knockCount = String(Number(canvas.dataset.knockCount || 0) + 1)
  return action
}
