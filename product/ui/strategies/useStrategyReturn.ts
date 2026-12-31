import { useEffect, useState } from 'react'
import { parseProductLink } from '../navigation.js'
import type { Strategy } from './model.js'
import type { StrategyReturnTarget } from './strategy-return.js'

function parseTarget(value: unknown): StrategyReturnTarget | undefined {
  if (!value || typeof value !== 'object') return undefined
  const params = new URLSearchParams({ 'huohuo-view': 'evolution' })
  for (const key of ['strategy', 'signal', 'preview', 'run'] as const) {
    const field = (value as Record<string, unknown>)[key]
    if (typeof field === 'string') params.set(key, field)
  }
  const parsed = parseProductLink('#' + params.toString())
  return parsed?.strategy
    ? { strategy: parsed.strategy, run: parsed.run, signal: parsed.signal, preview: parsed.preview }
    : undefined
}
function initialTarget() {
  const fromHash = parseProductLink(location.hash)
  if (fromHash?.view === 'evolution') return parseTarget(fromHash)
  try {
    return parseTarget(JSON.parse(sessionStorage.getItem('huohuo-strategy-return') || 'null'))
  } catch {
    return undefined
  }
}
function clearSavedTarget() {
  const current = parseProductLink(location.hash)
  if (current?.view === 'evolution' && current.strategy)
    history.replaceState(history.state, '', '#huohuo-view=evolution')
  try {
    sessionStorage.removeItem('huohuo-strategy-return')
  } catch {
    /* Browser storage can be unavailable. */
  }
}
type DetailPath = {
  ids: string[]
  initialTab?: 'overview' | 'evolution'
  target?: StrategyReturnTarget
}

/** A reminder starts a new path. Manual navigation never rereads an old URL. */
export function useStrategyReturn(strategies: Strategy[] | undefined) {
  const [state, setState] = useState<DetailPath>(() => {
    const target = initialTarget()
    return { ids: target ? [target.strategy] : [], target }
  })
  useEffect(() => {
    const update = (event: Event) => {
      const target =
        event.type === 'huohuo-strategy-view'
          ? parseTarget((event as CustomEvent).detail)
          : parseTarget(parseProductLink(location.hash))
      if (target) setState({ ids: [target.strategy], target })
    }
    window.addEventListener('huohuo-strategy-view', update)
    window.addEventListener('hashchange', update)
    return () => {
      window.removeEventListener('huohuo-strategy-view', update)
      window.removeEventListener('hashchange', update)
    }
  }, [])
  // Resolve each layer against the current snapshot, skipping deleted strategies.
  const details = state.ids.flatMap((id) => strategies?.find((s) => s.id === id) ?? [])
  const open = (id: string, initialTab: DetailPath['initialTab'] = 'overview') => {
    clearSavedTarget()
    const ids = details.map((s) => s.id)
    const previous = ids.indexOf(id)
    // Selecting an ancestor opens its details directly. Closing a child instead
    // preserves the family tree and the button that opened it.
    setState({
      ids: previous < 0 ? [...ids, id] : ids.slice(0, previous + 1),
      initialTab,
      target: previous < 0 ? undefined : { strategy: id },
    })
  }
  const close = () => {
    clearSavedTarget()
    setState({ ids: details.slice(0, -1).map((s) => s.id) })
  }
  const clearReturn = () => {
    clearSavedTarget()
    setState((current) => (current.target ? { ...current, target: undefined } : current))
  }
  return { details, open, close, initialTab: state.initialTab, target: state.target, clearReturn }
}
