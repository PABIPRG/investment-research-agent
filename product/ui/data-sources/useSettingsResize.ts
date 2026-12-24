import { useLayoutEffect, useRef } from 'react'
import type { Selections } from './agreement-model.js'
import type { Scope } from './model.js'
import type { ScopeSelection } from './scope-editor.js'

// DSH replaces its settings section when the layout crosses the mobile breakpoint.
// Hand non-destructive choices only to the replacement section in this frame.
// Never transfer an acknowledgement, signed preview, credential or pending write.
export type ScopeDraft = Pick<Scope, 'rights' | 'rules'> &
  ScopeSelection & {
    maxDays: string
    expires: string
    expanded: boolean
  }
type Pending =
  | { id: string; choices: Selections }
  | { id: string; revision: number; scopeRevision: number; draft: ScopeDraft }
let moving: Pending | undefined

export function usePreserveDraft(value: () => Pending | undefined) {
  const latest = useRef(value)
  useLayoutEffect(() => {
    latest.current = value
  }, [value])
  useLayoutEffect(() => {
    const width = window.innerWidth
    return () => {
      if (width === window.innerWidth) return
      const carry = latest.current()
      if (!carry) return
      moving = carry
      requestAnimationFrame(() => {
        if (moving === carry) moving = undefined
      })
    }
  }, [])
}

export function usePreserveChoices(id: string | undefined, choices: Selections) {
  usePreserveDraft(() => {
    const safe = Object.entries(choices).filter(
      ([, c]) => !c.ack && ['pause', 'switch', 'detach', 'omit', 'rebind'].includes(c.action),
    )
    return id && safe.length ? { id, choices: Object.fromEntries(safe) } : undefined
  })
}

export function useResizedDialog() {
  const draft = useRef<Pending>()
  useLayoutEffect(() => {
    if (moving) {
      draft.current = moving
      moving = undefined
    }
  }, [])
  return draft
}
