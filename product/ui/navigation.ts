import { productFetch } from './transport.js'
import type { DshUiContext } from './dsh-face.js'
const views: Record<string, string | null> = {
  chat: null,
  mandates: 'huohuo-research',
  investment: 'huohuo-investment',
  notifications: 'huohuo-notifications',
  activity: 'huohuo-activity',
  evolution: 'huohuo-evolution',
}
export function parseProductLink(hash: string): {
  view: string
  mandate: string | null
  decision?: string
  execution?: string
  session?: string
  attention?: string
  run?: string
  strategy?: string
  signal?: string
  preview?: string
} | null {
  const params = new URLSearchParams(hash.replace(/^#/, '')),
    view = params.get('huohuo-view'),
    mandate = params.get('mandate')
  if (
    !view ||
    !Object.hasOwn(views, view) ||
    [...params.keys()].some(
      (k) =>
        ![
          'huohuo-view',
          'mandate',
          'decision',
          'execution',
          'session',
          'attention',
          'run',
          'strategy',
          'signal',
          'preview',
        ].includes(k),
    ) ||
    [...params.keys()].some((k) => params.getAll(k).length !== 1) ||
    params.getAll('huohuo-view').length !== 1 ||
    params.getAll('mandate').length > 1
  )
    return null
  if (mandate && (view !== 'mandates' || !/^MND_[a-f0-9]{32}$/.test(mandate))) return null
  if (params.has('decision') && params.has('execution')) return null
  if (
    params.has('attention') &&
    !((view === 'mandates' && mandate) || (view === 'chat' && params.has('session')))
  )
    return null
  const strategy = params.get('strategy')
  if (strategy && (view !== 'evolution' || !/^(?:STR_[a-f0-9]{24}|pool)$/.test(strategy)))
    return null
  if (
    params.has('signal') &&
    (view !== 'evolution' ||
      !strategy ||
      strategy === 'pool' ||
      !/^SIG_[a-f0-9]{32}$/.test(params.get('signal')!))
  )
    return null
  if (
    params.has('preview') &&
    (view !== 'evolution' || !strategy || !/^[a-f0-9]{32}$/.test(params.get('preview')!))
  )
    return null
  if (params.has('signal') && params.has('preview')) return null
  if (
    params.has('run') &&
    (!strategy ||
      strategy === 'pool' ||
      params.has('signal') ||
      params.has('preview') ||
      !/^SRN_[a-f0-9]{32}$/.test(params.get('run')!))
  )
    return null
  const extra: Record<string, string> = {}
  for (const key of ['strategy', 'signal', 'preview', 'run'])
    if (params.get(key)) extra[key] = params.get(key)!
  for (const key of ['decision', 'execution', 'session', 'attention']) {
    const value = params.get(key)
    if (!value) continue
    if (
      key === 'decision' &&
      (view !== 'mandates' || !mandate || !/^DEC_[a-f0-9]{32}$/.test(value))
    )
      return null
    if (key === 'execution' && (view !== 'mandates' || !mandate || !/^[a-f0-9-]{36}$/.test(value)))
      return null
    if (key === 'session' && (view !== 'chat' || !/^[\w-]{1,200}$/.test(value))) return null
    if (key === 'attention' && !/^ATN_[a-f0-9]{32}$/.test(value)) return null
    extra[key] = value
  }
  return { view, mandate, ...extra }
}
export function canonicalProductHref(href: string, base: string) {
  try {
    const current = new URL(base),
      url = new URL(href, current)
    if (
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      url.origin !== current.origin &&
      url.pathname === '/' &&
      !url.search &&
      parseProductLink(url.hash)
    )
      return new URL('/' + url.hash, current.origin).href
    return url.href
  } catch {
    return href
  }
}
export function installProductNavigation(ctx: DshUiContext) {
  ctx.effect(() => {
    const repair = (node: Element) => {
      const links = node.matches('a[href]') ? [node] : [...node.querySelectorAll('a[href]')]
      for (const a of links) {
        const href = a.getAttribute('href')!
        const next = canonicalProductHref(href, window.location.href)
        try {
          if (new URL(href, location.href).href !== next) a.setAttribute('href', next)
        } catch {
          /* Malformed third-party links never interrupt product navigation. */
        }
      }
    }
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof Element) repair(record.target)
        for (const node of record.addedNodes) if (node instanceof Element) repair(node)
      }
    })
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href'],
    })
    repair(document.body)
    const open = (hash: string) => {
      const target = parseProductLink(hash)
      if (!target) return false
      if (target.mandate) {
        sessionStorage.setItem(
          'huohuo-return',
          JSON.stringify({
            mandate: target.mandate,
            decision: target.decision,
            execution: target.execution,
            attention: target.attention,
          }),
        )
        window.dispatchEvent(new CustomEvent('huohuo-mandate-view', { detail: target.mandate }))
      }
      ctx.layout.selectPanel(views[target.view])
      if (target.strategy) {
        sessionStorage.setItem('huohuo-strategy-return', JSON.stringify(target))
        window.dispatchEvent(new CustomEvent('huohuo-strategy-view', { detail: target }))
      }
      if (target.session)
        window.dispatchEvent(new CustomEvent('huohuo-session-view', { detail: target.session }))
      if (target.attention)
        void productFetch('api/huohuo/notification-attention-command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: target.attention,
            action: 'view',
            request_key: crypto.randomUUID(),
          }),
        }).catch(() => {})
      else if (target.decision)
        void productFetch('api/huohuo/app-notification-command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'decision:' + target.decision }),
        }).catch(() => {})
      return true
    }
    const click = (event: MouseEvent) => {
      const a = (event.target as Element)?.closest?.('a[href]')
      if (!a || event.button !== 0 || event.metaKey || event.ctrlKey) return
      let url: URL
      try {
        url = new URL(a.getAttribute('href')!, window.location.href)
      } catch {
        return
      }
      if (
        url.origin === window.location.origin &&
        url.pathname === window.location.pathname &&
        open(url.hash)
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const hash = () => {
      open(window.location.hash)
    }
    document.addEventListener('click', click, true)
    window.addEventListener('hashchange', hash)
    hash()
    return () => {
      observer.disconnect()
      document.removeEventListener('click', click, true)
      window.removeEventListener('hashchange', hash)
    }
  }, '火火受控页面入口')
}
