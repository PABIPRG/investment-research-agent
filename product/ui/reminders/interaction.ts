type Interaction = {
  kind: string
  sessionId: string
  callId?: string
  review?: unknown
  result?: Promise<unknown>
  getSnapshot?: () => { closed?: boolean }
  subscribe?: (listener: () => void) => () => void
}

/** Watch DSH settlement, never a button click, tab switch or composer dismissal. */
export function observeInteraction(
  value: unknown,
  ended: (sessionId: string, callId?: string) => void,
) {
  const pending = value as Interaction | undefined
  if (!pending?.sessionId || pending.review !== undefined) return
  const finish = () => ended(pending.sessionId, pending.callId)
  if (pending.kind === 'approval') {
    let active = true
    void pending.result?.then(
      () => {
        if (active) finish()
      },
      () => {},
    )
    return () => {
      active = false
    }
  }
  if (pending.kind !== 'question' && pending.kind !== 'plan-review') return
  const check = () => {
    if (pending.getSnapshot?.().closed) finish()
  }
  const stop = pending.subscribe?.(check)
  check()
  return stop
}
