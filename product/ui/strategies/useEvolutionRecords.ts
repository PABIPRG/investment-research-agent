import { useState } from 'react'
import { request } from '../shared/api.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import type { Strategy, StrategyView } from './model.js'
import type { EvolutionPage } from './strategy-evolution.js'

type Filter = { page: number; changesOnly: boolean }
const first: Filter = { page: 1, changesOnly: false }

function usePage(id: string, version: string, { page, changesOnly }: Filter, paused = false) {
  const key = JSON.stringify(['evolution', id, version, page, changesOnly])
  const snapshot = useSnapshot<EvolutionPage>(
    key,
    async (signal) => {
      const result = await request<EvolutionPage>(
        'strategies',
        {
          strategy_id: id,
          evolution_page: page,
          changes_only: changesOnly,
        },
        signal,
      )
      if (
        result.strategy_id !== id ||
        result.page !== page ||
        result.changes_only !== changesOnly ||
        !Array.isArray(result.events)
      )
        throw Error('进化记录与当前策略不符')
      return result
    },
    { paused },
  )
  const data = snapshot.data
  const records =
    data?.strategy_id === id && data.page === page && data.changes_only === changesOnly
      ? data
      : undefined
  return { records, error: snapshot.error, retry: snapshot.refresh }
}

export function useEvolutionRecords(strategy: Strategy, view: StrategyView, historyOpen: boolean) {
  const [filter, setFilter] = useState(first)
  const head = view.runs.find(
    (r) =>
      ['evolve', 'apply'].includes(r.action) &&
      (r.strategy_id === strategy.id || r.subjects?.includes(strategy.id)),
  )
  const version = JSON.stringify([strategy.revision, head?.id, head?.status])
  // Keep the overview's own first page when paging or filtering the history.
  const overview = usePage(strategy.id, version, first)
  const showOtherPage = historyOpen && (filter.page !== 1 || filter.changesOnly)
  const other = usePage(strategy.id, version, filter, !showOtherPage)
  return { ...(showOtherPage ? other : overview), ...filter, setFilter }
}
export type EvolutionRecords = ReturnType<typeof useEvolutionRecords>
