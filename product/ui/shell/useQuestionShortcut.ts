import { useLayoutEffect, type RefObject } from 'react'
import { decorateEntityQuestions, clearEntityQuestionType } from '../dsh/entity-questions.js'

/** Route the active card shortcut through its native action; DSH owns validation and answers. */
export function useQuestionShortcut(root: RefObject<HTMLDivElement>, pending?: unknown) {
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const selector = '[data-question-key] .Mbwy4a_footerActions > button:last-child'
    const headings = '[data-question-key] .Mbwy4a_headingBlock'
    const update = () => {
      decorateEntityQuestions(el, pending)
      for (const heading of el.querySelectorAll<HTMLElement>(headings)) {
        heading.tabIndex = 0
        heading.setAttribute('role', 'region')
        heading.setAttribute('aria-label', '问题全文')
      }
      for (const button of el.querySelectorAll<HTMLButtonElement>(selector)) {
        const submit = ['提交', 'Submit'].includes(button.textContent?.trim() ?? '')
        if (submit) {
          if (button.dataset.huohuoQuestionSubmit !== 'true')
            button.dataset.huohuoQuestionSubmit = 'true'
          if (button.getAttribute('aria-keyshortcuts') !== 'Enter')
            button.setAttribute('aria-keyshortcuts', 'Enter')
        } else if (button.dataset.huohuoQuestionSubmit) {
          delete button.dataset.huohuoQuestionSubmit
          button.removeAttribute('aria-keyshortcuts')
        }
      }
    }
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (!target || (!el.contains(target) && target !== document.body)) return
      // A modal or unrelated editor owns its own keys. Never submit a background question.
      if (document.querySelector('dialog[open]')) return
      const cards = [...el.querySelectorAll<HTMLElement>('[data-question-key]')].filter(
        (card) => card.getClientRects().length > 0,
      )
      if (cards.length !== 1) return
      const card = cards[0]
      const inside = card.contains(target)
      const option = target.closest('[role="radio"], [role="checkbox"]')
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        event.shiftKey ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey
      ) {
        // The native option handler does not guard IME/modifiers/repeats.
        if (inside) event.stopPropagation()
        return
      }
      if (inside && target.closest('button, a, summary') && !option) return
      if (
        !inside &&
        target.closest('button, a, input, textarea, [contenteditable="true"], summary')
      )
        return
      const submit = card.querySelector<HTMLButtonElement>('[data-huohuo-question-submit]')
      if (!submit || submit.disabled || submit.getAttribute('aria-busy') === 'true') return
      // No selection/free text: keep native validation on the explicit submit button.
      const answered =
        card.querySelector('[aria-checked="true"]') ||
        [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].some(
          (field) => field.value.trim(),
        )
      if (!answered) return
      event.preventDefault()
      event.stopPropagation()
      submit.click()
    }
    document.addEventListener('keydown', keydown, true)
    const observer = new MutationObserver(update)
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    update()
    return () => {
      document.removeEventListener('keydown', keydown, true)
      observer.disconnect()
      for (const option of el.querySelectorAll<HTMLElement>('[data-huohuo-entity-type]')) {
        clearEntityQuestionType(option)
      }
      for (const heading of el.querySelectorAll<HTMLElement>(headings)) {
        heading.removeAttribute('tabindex')
        heading.removeAttribute('role')
        heading.removeAttribute('aria-label')
      }
      for (const button of el.querySelectorAll<HTMLButtonElement>(
        '[data-huohuo-question-submit]',
      )) {
        delete button.dataset.huohuoQuestionSubmit
        button.removeAttribute('aria-keyshortcuts')
      }
    }
  }, [root, pending])
}
