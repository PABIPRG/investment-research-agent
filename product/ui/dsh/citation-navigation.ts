import { evidencePath } from '../../source-evidence.js'

/** Compare receipt coordinates, never a model's display label or sequence number. */
export function evidenceKey(href: string, origin: string, rootOnly = false) {
  try {
    const url = new URL(href, origin)
    const id = url.searchParams.get('id')
    const session = url.searchParams.get('session')
    const execution = url.searchParams.get('execution')
    if (
      url.origin !== new URL(origin).origin ||
      url.pathname !== evidencePath ||
      !id ||
      !/^[a-f0-9]{64}$/.test(id) ||
      (!session && !execution)
    )
      return
    return JSON.stringify([
      session,
      execution,
      id,
      rootOnly ? '' : (url.searchParams.get('path') ?? ''),
    ])
  } catch {}
}

/** Enhance native Markdown links without changing its text, stored content or renderer. */
export function installCitationNavigation(index: HTMLElement, turn: number, running: boolean) {
  const conversation = index.closest('[data-huohuo-conversation]')
  if (!conversation) return
  const enhanced = new Set<HTMLAnchorElement>()
  const origin = window.location.origin
  const entries = () => [...index.querySelectorAll<HTMLElement>('[data-evidence-href]')]
  const find = (href: string) => {
    const key = evidenceKey(href, origin)
    if (!key) return
    return (
      entries().find((row) => evidenceKey(row.dataset.evidenceHref!, origin) === key) ??
      (running
        ? entries().find(
            (row) =>
              evidenceKey(row.dataset.evidenceHref!, origin, true) ===
              evidenceKey(href, origin, true),
          )
        : undefined)
    )
  }
  const decorate = () => {
    for (const node of conversation.querySelectorAll<HTMLElement>('[data-chat-turn]')) {
      if (node.dataset.chatTurn !== String(turn) || node.dataset.chatFlowKind !== 'assistant-step')
        continue
      for (const link of node.querySelectorAll<HTMLAnchorElement>('a[href]')) {
        const row = find(link.href)
        if (!row) {
          delete link.dataset.hhCitation
          link.classList.remove('huohuo-citation')
          enhanced.delete(link)
          continue
        }
        link.dataset.hhCitation = `[${row.dataset.evidenceNumber}]`
        link.classList.add('huohuo-citation')
        enhanced.add(link)
      }
    }
  }
  const click = (event: Event) => {
    const mouse = event as MouseEvent
    if (mouse.button !== 0 || mouse.metaKey || mouse.ctrlKey || mouse.shiftKey || mouse.altKey)
      return
    const link = (event.target as Element).closest<HTMLAnchorElement>('a.huohuo-citation')
    if (
      !link ||
      !enhanced.has(link) ||
      link.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn !== String(turn)
    )
      return
    const row = find(link.href)
    if (!row) return
    event.preventDefault()
    event.stopPropagation()
    for (
      let disclosure = row.closest('details');
      disclosure;
      disclosure = disclosure.parentElement?.closest('details') ?? null
    )
      disclosure.open = true
    row.focus({ preventScroll: true })
    row.scrollIntoView({
      block: 'center',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  decorate()
  const observer = new MutationObserver(decorate)
  observer.observe(conversation, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['href'],
  })
  conversation.addEventListener('click', click, true)
  return () => {
    observer.disconnect()
    conversation.removeEventListener('click', click, true)
    for (const link of enhanced) {
      delete link.dataset.hhCitation
      link.classList.remove('huohuo-citation')
    }
  }
}
