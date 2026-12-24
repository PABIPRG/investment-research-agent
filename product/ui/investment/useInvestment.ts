import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { request } from '../shared/api.js'
import type { Facts } from './types.js'
import { hydrateDisplayNames } from './display-names.js'
let cachedFacts: Facts | undefined
export function useInvestment() {
  const [facts, setFacts] = useState<Facts | undefined>(() => cachedFacts),
    [loading, setLoading] = useState(() => cachedFacts === undefined),
    [error, setError] = useState(''),
    [failure, setFailure] = useState<ReadFailure>()
  const hasData = useRef(cachedFacts !== undefined)
  const [refreshing, setRefreshing] = useState(false)
  const generation = useRef(0)
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const current = ++generation.current
    const active = () => !signal?.aborted && current === generation.current
    setLoading(!hasData.current)
    try {
      const next = await request<Facts>('investment', undefined, signal)
      if (active()) {
        setError('')
        setFailure(undefined)
        hasData.current = true
        cachedFacts = next
        setFacts(next)
        // Show saved quantities immediately; optional label lookup never blocks the table.
        void hydrateDisplayNames(
          next,
          (code) => {
            if (!active()) return Promise.reject(new Error('名称读取已停止'))
            return request('security-search', { query: code }, signal)
          },
          async () => {
            if (!active()) return
            const labeled = await request<Facts>('investment', undefined, signal)
            if (active())
              setFacts((old) => {
                const chosen = old && old.version > labeled.version ? old : labeled
                cachedFacts = chosen
                return chosen
              })
          },
        ).catch(() => {})
      }
    } catch (e) {
      if (active()) {
        const issue = readFailure(e)
        setFailure(issue)
        setError(issue.title)
        if (issue.kind === 'access') {
          cachedFacts = undefined
          setFacts(undefined)
          hasData.current = false
        }
      }
    } finally {
      if (active()) {
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [])
  useEffect(() => {
    const abort = new AbortController()
    void refresh(abort.signal)
    const changed = () => void refresh(abort.signal)
    window.addEventListener('huohuo-investment-changed', changed)
    return () => {
      generation.current++
      abort.abort()
      window.removeEventListener('huohuo-investment-changed', changed)
    }
  }, [refresh])
  return {
    facts,
    loading,
    error,
    failure,
    refreshing,
    refresh: () => {
      setRefreshing(true)
      // The same invalidation refreshes both the facts and the mounted account snapshot once.
      window.dispatchEvent(new Event('huohuo-investment-changed'))
    },
  }
}
