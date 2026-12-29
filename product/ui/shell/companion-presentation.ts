import { useLayoutEffect, useSyncExternalStore } from 'react'
import type { CompanionMotion } from '../companion-state.js'
const listeners = new Set<() => void>()
let snapshot = { motion: 'idle' as CompanionMotion, arrival: false, visible: false }
export function presentCompanion(next: typeof snapshot) {
  if (JSON.stringify(next) === JSON.stringify(snapshot)) return
  snapshot = next
  for (const fn of listeners) fn()
}
export function usePresentCompanion({ motion, arrival, visible }: typeof snapshot) {
  useLayoutEffect(
    () => () => presentCompanion({ motion: 'idle', arrival: false, visible: false }),
    [],
  )
  useLayoutEffect(() => {
    const show = () => presentCompanion({ motion, arrival, visible })
    // Brief gaps between a result and the next token are not new thinking phases.
    // Let a visible tool find its own pose before picking a generic study loop.
    if (visible && snapshot.visible && (motion === 'thinking' || motion === 'working')) {
      const timer = window.setTimeout(show, motion === 'working' ? 320 : 160)
      return () => window.clearTimeout(timer)
    }
    show()
  }, [motion, arrival, visible])
}
export function useCompanionPresentation() {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    () => snapshot,
  )
}
