import { useLayoutEffect, useState, type RefObject } from 'react'

const questionSelector = '[data-huohuo-conversation][data-question="true"]'

/** A pending confirmation owns the bottom of the chat; reminders fold out of its way. */
export function useQuestionOpen() {
  const [open, setOpen] = useState(() => !!document.querySelector(questionSelector))
  useLayoutEffect(() => {
    const update = () => setOpen(!!document.querySelector(questionSelector))
    const observer = new MutationObserver(update)
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-question'],
    })
    update()
    return () => observer.disconnect()
  }, [])
  return open
}

/** Lift the reminder card above the chat composer so send and model controls stay reachable. */
export function useComposerClearance(layer: RefObject<HTMLElement>, active: boolean) {
  useLayoutEffect(() => {
    const el = layer.current
    if (!el) return
    if (!active) {
      el.style.removeProperty('--hh-reminder-bottom')
      return
    }
    let seat: HTMLElement | null = null
    const resize = new ResizeObserver(() => update())
    const update = () => {
      const next = document.querySelector<HTMLElement>('[data-composer-seat]')
      if (next !== seat) {
        if (seat) resize.unobserve(seat)
        seat = next
        if (seat) resize.observe(seat)
      }
      // A pending confirmation renders its own card inside the seat; avoid that card, not the seat.
      const target = seat?.querySelector<HTMLElement>('[data-question-key] > section') ?? seat
      const rect = target?.getBoundingClientRect()
      const top = rect?.top
      // The card is at most 380px wide plus a 20px edge gap; a narrower composer leaves it clear.
      const clear = !rect || rect.right <= innerWidth - 400
      if (clear || top === undefined || top <= 0 || top >= innerHeight) {
        el.style.removeProperty('--hh-reminder-bottom')
        return
      }
      const lift = Math.min(innerHeight - top + 12, innerHeight - 240)
      el.style.setProperty('--hh-reminder-bottom', `${Math.round(Math.max(20, lift))}px`)
    }
    const observer = new MutationObserver(update)
    observer.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      resize.disconnect()
      window.removeEventListener('resize', update)
      el.style.removeProperty('--hh-reminder-bottom')
    }
  }, [layer, active])
}
