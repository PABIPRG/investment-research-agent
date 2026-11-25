import type { SelectionSpan } from './types.js'
type Request = { selection: SelectionSpan; query: string }
const listeners = new Map<string, Set<(request: Request) => void>>()
export function listenPicker(session: string, listener: (request: Request) => void) {
  const group = listeners.get(session) || new Set()
  group.add(listener)
  listeners.set(session, group)
  return () => {
    group.delete(listener)
    if (!group.size) listeners.delete(session)
  }
}
/** Transient UI coordination only; never writes a draft or business state. */
export function openPicker(session: string, request: Request) {
  const listener = [...(listeners.get(session) || [])].at(-1)
  listener?.(request)
  return !!listener
}
