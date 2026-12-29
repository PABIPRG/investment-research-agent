import { useLayoutEffect, useState, type RefObject } from 'react'
import { viewportChange, visibleViewport } from '../shared/visibleViewport.js'

const conversation = '[data-huohuo-conversation]'
const home = conversation + '[data-arrival="true"]'

export const shortViewport = () => visibleViewport().height <= 660

/** Keep the primary action available on short screens and during confirmation. */
export function useCompactReminder() {
  const [compact, setCompact] = useState(false)
  useLayoutEffect(() => {
    let short = shortViewport()
    const update = () =>
      setCompact(
        !!document.querySelector(
          conversation + '[data-question="true"], [data-huohuo-chat-body] > form',
        ) ||
          (short && !!document.querySelector(conversation)),
      )
    const resize = () => {
      short = shortViewport()
      update()
    }
    const observer = new MutationObserver(update)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-question', 'data-arrival'],
    })
    window.addEventListener(viewportChange, resize)
    update()
    return () => {
      window.removeEventListener(viewportChange, resize)
      observer.disconnect()
    }
  }, [])
  return compact
}

/** Home centers the whole group in the remaining space. Active chats have a fixed composer. */
export function useComposerClearance(layer: RefObject<HTMLElement>, active: boolean) {
  useLayoutEffect(() => {
    const el = layer.current
    if (!el || !active) return
    let seat: HTMLElement | null = null
    let reminder: HTMLElement | null = null
    let welcome: HTMLElement | null = null
    const resize = new ResizeObserver(() => update())
    const update = () => {
      const next = document.querySelector<HTMLElement>('[data-composer-seat]')
      const item = el.querySelector<HTMLElement>('[data-huohuo-reminder]')
      const arrival = document.querySelector<HTMLElement>(home)
      if (next !== seat || item !== reminder || arrival !== welcome) {
        resize.disconnect()
        welcome?.style.removeProperty('--hh-reminder-space')
        seat = next
        reminder = item
        welcome = arrival
        if (seat) resize.observe(seat)
        if (reminder) resize.observe(reminder)
      }
      if (welcome && reminder) {
        el.style.removeProperty('--hh-reminder-bottom')
        const beside =
          seat && seat.getBoundingClientRect().right <= reminder.getBoundingClientRect().left
        const space = beside ? 0 : reminder.offsetHeight + 36
        welcome.style.setProperty('--hh-reminder-space', space + 'px')
        return
      }
      // A pending confirmation renders its own card inside the seat.
      const target = seat?.querySelector<HTMLElement>('[data-question-key] > section') ?? seat
      const rect = target?.getBoundingClientRect()
      const top = rect?.top
      const bounds = el.getBoundingClientRect()
      const clear = !rect || rect.right <= bounds.right - 400
      if (clear || top === undefined || top <= bounds.top || top >= bounds.bottom) {
        el.style.removeProperty('--hh-reminder-bottom')
        return
      }
      const lift = Math.min(bounds.bottom - top + 12, bounds.height - 240)
      el.style.setProperty('--hh-reminder-bottom', Math.round(Math.max(20, lift)) + 'px')
    }
    const observer = new MutationObserver(update)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-arrival', 'data-question'],
    })
    window.addEventListener(viewportChange, update)
    update()
    return () => {
      observer.disconnect()
      resize.disconnect()
      window.removeEventListener(viewportChange, update)
      el.style.removeProperty('--hh-reminder-bottom')
      welcome?.style.removeProperty('--hh-reminder-space')
    }
  }, [layer, active])
}
