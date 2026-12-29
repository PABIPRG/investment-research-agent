import { useLayoutEffect, useMemo, useState, type RefObject } from 'react'
import type { ChatRuntime } from '../dsh-face.js'
import { activeStudy, type Study } from './study-call.js'
import type { UiText } from '../i18n/runtime.js'

/** Only link the foreground call to its own rendered DSH row in this session and turn. */
export function useStudy(props: ChatRuntime, root: RefObject<HTMLElement>, enabled: boolean) {
  const calls = props.useTrajectory((s) => s.runningCalls)
  const task = useMemo(() => (enabled ? activeStudy(calls) : undefined), [calls, enabled])
  const [active, setActive] = useState<string>()
  const id = task?.callId,
    turn = task?.turn,
    motion = task?.motion
  useLayoutEffect(() => {
    const el = root.current
    if (!el || !id || !motion) return
    let target: HTMLElement | undefined
    let timer: number | undefined
    const clear = () => {
      window.clearTimeout(timer)
      if (target) delete target.dataset.hhStudy
      setActive(undefined)
    }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.target !== target) continue
        clear()
        if (entry.isIntersecting && entry.intersectionRect.height > 0)
          timer = window.setTimeout(() => {
            if (!target?.isConnected || !target.getClientRects().length) return
            target.dataset.hhStudy = motion
            setActive(id)
          }, 240)
      }
    })
    const find = () => {
      const row = Array.from(el.querySelectorAll<HTMLElement>('[data-chat-call-id]')).find(
        (node) =>
          node.dataset.chatCallId === id &&
          node.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn === String(turn),
      )
      // DSH folds process details by default. Link its single live progress row only
      // when the exact dispatched call is present in that turn of this session.
      const next =
        row &&
        (row.getBoundingClientRect().height
          ? row
          : (el.querySelector<HTMLElement>('[data-chat-running]') ?? undefined))
      if (target === next) return
      if (target) {
        observer.unobserve(target)
        clear()
      }
      target = next
      if (target) observer.observe(target)
    }
    const rows = new MutationObserver(find)
    rows.observe(el, {
      childList: true,
      subtree: true,
      attributeFilter: ['aria-expanded', 'data-turn-process-hidden'],
    })
    find()
    return () => {
      rows.disconnect()
      observer.disconnect()
      clear()
    }
  }, [root, props.sessionId, id, turn, motion])
  return active && active === id ? task : undefined
}

export function studyLabel(study: Study, t: UiText) {
  if (!study.detail) return t(`chat.${study.motion}`)
  return t(`chat.${study.motion}Count`, { count: study.detail })
}
