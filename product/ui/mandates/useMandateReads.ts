import { useCallback, useEffect, useRef, useState } from 'react'
import { useSnapshot } from '../shared/useSnapshot.js'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import type { MandateView } from './model.js'
import { readMandateSummaries, refreshMandate } from './read-summaries.js'

type List = { items: MandateView[] }

export function useMandateReads(selected: string | undefined, paused: boolean, refresh: number) {
  const selection = useRef(selected)
  selection.current = selected
  const snapshot = useSnapshot<List>(
    'mandates:' + refresh,
    async (signal) => {
      const data = await readMandateSummaries(signal)
      const id = selection.current
      // Deep links can target a record excluded from the ordinary list.
      if (id && !data.items.some((row) => row.mandate.mandate_id === id))
        return refreshMandate(data, id, signal)
      return data
    },
    {
      paused,
      pollMs: (data) =>
        data.items.some(
          (x) =>
            x.active_execution ??
            x.executions.some((e) => ['queued', 'running'].includes(e.status)),
        )
          ? 3000
          : 60000,
    },
  )
  const { readPart } = snapshot
  const [attempt, retry] = useState(0)
  const [reading, setReading] = useState<string>()
  const [failed, setFailed] = useState<{ id: string; data: List; issue: ReadFailure }>()
  const retryDetail = useCallback(() => retry((n) => n + 1), [])
  useEffect(() => {
    setFailed(undefined)
    setReading(selected)
    if (!selected) return
    const controller = new AbortController()
    const { signal } = controller
    void readPart(signal, (data, partSignal) => refreshMandate(data, selected, partSignal)).then(
      (result) => {
        if (signal.aborted) return
        if (result) setFailed({ id: selected, data: result.base, issue: result.issue })
        setReading(undefined)
      },
    )
    return () => controller.abort()
  }, [readPart, selected, attempt])
  const detailFailure =
    failed && failed.data === snapshot.data && failed.id === selected ? failed.issue : undefined
  return {
    ...snapshot,
    detailFailure,
    readingDetail: !!selected && reading === selected,
    retryDetail,
  }
}
