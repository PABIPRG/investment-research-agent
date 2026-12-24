import { useEffect, useState, type RefObject } from 'react'
import { mandateName } from '../business-model.js'
import { read, type ExecutionList } from '../model.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import { productFetch } from '../transport.js'

export function useOnceQueries(enabled: boolean, headingRef: RefObject<HTMLHeadingElement>) {
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!enabled) return
    const abort = new AbortController()
    Promise.all(
      ['mandates', 'investment'].map((path) =>
        productFetch(`api/huohuo/${path}`, { signal: abort.signal }).then((r) =>
          r.ok ? r.json() : null,
        ),
      ),
    )
      .then(([m, f]) => {
        const result: Record<string, string> = {}
        for (const x of [
          ...(f?.holdings || []),
          ...(f?.watchlist || []),
          ...(f?.corrections || []),
        ])
          if (x.name && x.name !== x.ticker) result[x.ticker] = x.name
        for (const x of m?.items || [])
          if (
            x.revision.basis?.entity_confirmation?.label &&
            !x.revision.scope.entity_id.startsWith('INDEX:')
          )
            result[x.revision.scope.entity_id.split(':').at(-1)] = mandateName(x)
        setNames(result)
      })
      .catch(() => {})
    return () => abort.abort()
  }, [enabled])
  const [selected, setSelected] = useState<string>()
  const [filter, setFilter] = useState('all')
  const [cursors, setCursors] = useState<string[]>([])
  const before = cursors.at(-1)
  const query = {
    category: 'once' as const,
    ...(filter === 'all' ? {} : { status: filter }),
    ...(before ? { before } : {}),
  }
  const key = JSON.stringify(query)
  const snapshot = useSnapshot(
    `once:${key}`,
    async (signal) => ({
      key,
      page: await read<ExecutionList>('executions', signal, undefined, query),
    }),
    {
      paused: !enabled,
      pollMs: (value) =>
        value.page.executions.some((row) => ['queued', 'running'].includes(row.status))
          ? 3000
          : 60000,
    },
  )
  const current = snapshot.data?.key === key ? snapshot.data.page : undefined
  const switching = !current && !!snapshot.data && !snapshot.error
  const data = current ?? (switching ? snapshot.data?.page : undefined)
  const list = { ...snapshot, data, loading: enabled && !data && !snapshot.error }
  const focusHeading = () => requestAnimationFrame(() => headingRef.current?.focus())
  const changeFilter = (value: string) => {
    setFilter(value)
    setCursors([])
    focusHeading()
  }
  return {
    names,
    selected,
    setSelected,
    filter,
    cursors,
    setCursors,
    data,
    switching,
    list,
    rows: data?.executions ?? [],
    focusHeading,
    changeFilter,
  }
}
export type OnceQueriesModel = ReturnType<typeof useOnceQueries>
