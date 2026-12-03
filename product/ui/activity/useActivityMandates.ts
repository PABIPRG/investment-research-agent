import { useSnapshot } from '../shared/useSnapshot.js'
import { useEffect, useRef, useState } from 'react'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import {
  loadActivityMandates,
  loadMoreActivity,
  activityItems,
  hasMoreActivity,
  hasMoreRecentActivity,
} from './read-mandates.js'
/** Reuse product read isolation: background polling keeps controls and snapshots stable. */
export function useActivityMandates() {
  const snapshot = useSnapshot('activity-mandates', loadActivityMandates, {
    pollMs: (data) => (data.expanded ? undefined : 30000),
  })
  const pending = useRef<AbortController>()
  const [moreLoading, setMoreLoading] = useState(false)
  const [moreFailure, setMoreFailure] = useState<ReadFailure>()
  useEffect(() => () => pending.current?.abort(), [])
  const loadMore = async () => {
    if (!snapshot.data || pending.current || snapshot.loading || snapshot.refreshing) return
    snapshot.invalidate()
    const controller = new AbortController()
    pending.current = controller
    setMoreLoading(true)
    setMoreFailure(undefined)
    try {
      const next = await loadMoreActivity(snapshot.data, controller.signal)
      if (!controller.signal.aborted) snapshot.replace(next)
    } catch (error) {
      if (!controller.signal.aborted) setMoreFailure(readFailure(error))
    } finally {
      if (!controller.signal.aborted) {
        setMoreLoading(false)
        pending.current = undefined
      }
    }
  }
  const refresh = () => {
    pending.current?.abort()
    pending.current = undefined
    setMoreLoading(false)
    setMoreFailure(undefined)
    snapshot.refresh()
  }
  return {
    items: activityItems(snapshot.data),
    listComplete: snapshot.data !== undefined && snapshot.data.next_cursor == null,
    complete:
      snapshot.data !== undefined &&
      snapshot.data.next_cursor == null &&
      !hasMoreActivity(snapshot.data),
    hasMore: hasMoreActivity(snapshot.data),
    hasMoreRecent: (now: number) => hasMoreRecentActivity(snapshot.data, now),
    moreLoading,
    moreFailure,
    loadMore,
    at: snapshot.at,
    error: snapshot.error,
    failure: snapshot.failure,
    loading: snapshot.loading,
    refreshing: snapshot.refreshing || moreLoading,
    refresh,
  }
}
