import { useLayoutEffect, type RefObject } from 'react'
import { consumeFocus } from './store.js'
import { shortViewport } from './useReminderPlacement.js'

/** Only the app's foreground owner gets one short, non-interactive edge cue. */
export function useRiskFocus(
  layer: RefObject<HTMLElement>,
  id: string | undefined,
  defer: boolean,
) {
  useLayoutEffect(() => {
    const el = layer.current
    if (!el || !id || !consumeFocus(id) || defer || el.hidden) return
    const reduced = matchMedia('(prefers-reduced-motion: reduce)')
    if (
      reduced.matches ||
      !document.hasFocus() ||
      shortViewport() ||
      document.querySelector(
        'dialog[open], [role="dialog"][aria-modal="true"], [data-question="true"]',
      ) ||
      document.activeElement?.closest(
        'input,textarea,select,[contenteditable="true"],[role="textbox"]',
      )
    )
      return
    const stop = () => {
      delete el.dataset.riskFocus
      controller.abort()
    }
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    el.dataset.riskFocus = 'true'
    document.addEventListener('pointerdown', stop, options)
    document.addEventListener('keydown', stop, options)
    document.addEventListener('beforeinput', stop, options)
    document.addEventListener('visibilitychange', stop, options)
    window.addEventListener('blur', stop, { signal: controller.signal })
    reduced.addEventListener('change', stop, options)
    const timer = window.setTimeout(stop, 1200)
    return () => {
      clearTimeout(timer)
      stop()
    }
  }, [layer, id, defer])
}
