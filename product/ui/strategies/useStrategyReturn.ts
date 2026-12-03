import { useEffect, useState } from 'react'
import { parseProductLink } from '../navigation.js'
function target() {
  const fromHash = parseProductLink(location.hash)
  if (fromHash?.view === 'evolution') return fromHash
  try {
    const saved = JSON.parse(sessionStorage.getItem('huohuo-strategy-return') || 'null')
    if (!saved) return null
    const params = new URLSearchParams({ 'huohuo-view': 'evolution' })
    for (const key of ['strategy', 'signal', 'preview'])
      if (typeof saved[key] === 'string') params.set(key, saved[key])
    return parseProductLink('#' + params.toString())
  } catch {
    return null
  }
}
export function useStrategyReturn() {
  const state = useState<string | undefined>(() => target()?.strategy),
    setSelected = state[1]
  useEffect(() => {
    const update = () => {
      const next = target()
      if (next?.strategy) setSelected(next.strategy)
    }
    window.addEventListener('huohuo-strategy-view', update)
    window.addEventListener('hashchange', update)
    return () => {
      window.removeEventListener('huohuo-strategy-view', update)
      window.removeEventListener('hashchange', update)
    }
  }, [setSelected])
  return state
}
export function useSignalReturn(strategyId: string) {
  const [signal, setSignal] = useState(() =>
    target()?.strategy === strategyId ? target()?.signal : undefined,
  )
  useEffect(() => {
    const update = () => {
      const next = target()
      setSignal(next?.strategy === strategyId ? next.signal : undefined)
    }
    update()
    window.addEventListener('huohuo-strategy-view', update)
    window.addEventListener('hashchange', update)
    return () => {
      window.removeEventListener('huohuo-strategy-view', update)
      window.removeEventListener('hashchange', update)
    }
  }, [strategyId])
  useEffect(() => {
    if (!signal) return
    const frame = requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-returned-signal="true"]')?.focus(),
    )
    return () => cancelAnimationFrame(frame)
  }, [signal])
  return signal
}
