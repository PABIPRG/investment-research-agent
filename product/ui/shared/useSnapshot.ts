import { useCallback, useEffect, useRef, useState } from 'react'
import { ReadCycle } from './read-cycle.js'
import { readFailure, type ReadFailure } from './read-failure.js'

/** Session-local memory cache (SWR) to prevent route/tab switch layout jitter; cleared on access loss. */
const memoryCache = new Map<string, { data: unknown; at: number }>()
function writeCache(key: string, data: unknown, at: number) {
  memoryCache.delete(key)
  memoryCache.set(key, { data, at })
  if (memoryCache.size > 64) {
    const oldest = memoryCache.keys().next().value
    if (oldest !== undefined) memoryCache.delete(oldest)
  }
}

/** Background reads preserve controls, drafts and the last successful snapshot. */
export function useSnapshot<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  options: { pollMs?: (data: T) => number | undefined; paused?: boolean } = {},
) {
  const cached = memoryCache.get(key) as { data: T; at: number } | undefined
  const [data, setData] = useState<T | undefined>(() => cached?.data),
    [loading, setLoading] = useState(() => cached === undefined),
    [refreshing, setRefreshing] = useState(false),
    [error, setError] = useState(''),
    [failure, setFailure] = useState<ReadFailure>(),
    [at, setAt] = useState(() => cached?.at ?? 0)
  const cycle = useRef(new ReadCycle()),
    part = useRef(new ReadCycle()),
    current = useRef({ key, data, load, options, at }),
    timer = useRef<ReturnType<typeof setTimeout>>(),
    mounted = useRef(false)
  current.current = { key, data, load, options, at }
  const fail = useCallback((issue: ReadFailure) => {
    setFailure(issue)
    setError(issue.title)
    if (issue.kind === 'access') {
      memoryCache.clear()
      current.current.data = undefined
      setData(undefined)
      setAt(0)
    }
  }, [])
  // A targeted read must not postpone polling, replace newer writes or mark the entire list fresh.
  const readPart = useCallback(
    async (signal: AbortSignal, loadPart: (base: T, signal: AbortSignal) => Promise<T>) => {
      const { data: base, key, options, at } = current.current
      if (!mounted.current || base === undefined || cycle.current.pending || options.paused) return
      const ticket = part.current.begin()
      const combined = AbortSignal.any([signal, ticket.signal])
      try {
        const next = await loadPart(base, combined)
        if (combined.aborted || !ticket.current() || base !== current.current.data) return
        writeCache(key, next, at)
        current.current.data = next
        setData(next)
      } catch (error) {
        if (combined.aborted || !ticket.current()) return
        const issue = readFailure(error)
        if (issue.kind === 'access') fail(issue)
        else return { base, issue }
      } finally {
        if (ticket.current()) ticket.finish()
      }
    },
    [fail],
  )
  const read = useCallback(
    async (manual = false) => {
      if (!mounted.current || current.current.options.paused) return
      if (cycle.current.pending) {
        if (manual) setRefreshing(true)
        return
      }
      clearTimeout(timer.current)
      part.current.invalidate()
      const ticket = cycle.current.begin()
      const requestKey = current.current.key
      setLoading(current.current.data === undefined)
      setRefreshing(manual)
      try {
        const next = await current.current.load(ticket.signal)
        if (ticket.current()) {
          const now = Date.now() / 1000
          writeCache(requestKey, next, now)
          current.current.data = next
          setData(next)
          setAt(now)
          setError('')
          setFailure(undefined)
        }
      } catch (e) {
        if (ticket.current()) fail(readFailure(e))
      } finally {
        if (ticket.current()) {
          ticket.finish()
          setLoading(false)
          setRefreshing(false)
          const value = current.current.data
          const delay = value === undefined ? 30000 : current.current.options.pollMs?.(value)
          if (delay && mounted.current)
            timer.current = setTimeout(() => {
              if (document.visibilityState === 'visible') void read()
            }, delay)
        }
      }
    },
    [fail],
  )
  const invalidate = useCallback(() => {
    clearTimeout(timer.current)
    part.current.invalidate()
    cycle.current.invalidate()
    setRefreshing(false)
    setLoading(false)
  }, [])
  const replace = useCallback(
    (update: T | ((old: T | undefined) => T | undefined)) => {
      invalidate()
      const next =
        typeof update === 'function'
          ? (update as (old?: T) => T | undefined)(current.current.data)
          : update
      const now = Date.now() / 1000
      if (next === undefined) memoryCache.delete(current.current.key)
      else writeCache(current.current.key, next, now)
      current.current.data = next
      setData(next)
      setAt(now)
    },
    [invalidate],
  )
  useEffect(() => {
    mounted.current = true
    cycle.current.invalidate()
    void read()
    const visible = () => {
      if (document.visibilityState === 'visible') void read()
    }
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted.current = false
      part.current.invalidate()
      clearTimeout(timer.current)
      cycle.current.invalidate()
      document.removeEventListener('visibilitychange', visible)
    }
  }, [key, read])
  useEffect(() => {
    if (options.paused) invalidate()
    else void read()
  }, [options.paused, invalidate, read])
  return {
    data,
    loading,
    refreshing,
    error,
    failure,
    at,
    replace,
    readPart,
    invalidate,
    refresh: () => void read(true),
    revalidate: () => void read(),
  }
}
