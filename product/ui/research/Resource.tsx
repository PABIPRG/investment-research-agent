import { useSnapshot } from '../shared/useSnapshot.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import type { ReadFailure } from '../shared/read-failure.js'
import { label, read, states } from '../model.js'
import css from '../Query.module.css'
import { StatusTag } from '../shared/StatusTag.js'
import { ReadStatus } from '../shared/ReadStatus.js'
export interface Resource<T> {
  data?: T
  failure?: ReadFailure
  error?: string
  loading: boolean
  refreshing?: boolean
  refresh?: () => void
  at?: number
}

/** Component-local reads cancel on navigation and never overwrite a newer selection. */
export function useRead<T>(
  kind: Parameters<typeof read>[0],
  refresh: number,
  id?: string,
): Resource<T> {
  const snapshot = useSnapshot<T>(
    `${kind}:${id || ''}:${refresh}`,
    (signal) => read<T>(kind, signal, id),
    {
      pollMs: (value) => {
        const data = value as any
        return data.executions?.some((x: any) => ['queued', 'running'].includes(x.status)) ||
          ['queued', 'running'].includes(data.execution?.status)
          ? 3000
          : 60000
      },
    },
  )
  return { ...snapshot, at: snapshot.at || undefined }
}
export function State({ value }: { value: string }) {
  const tone = ['failed', 'interrupted'].includes(value)
    ? 'danger'
    : value === 'cancelled'
      ? 'muted'
      : 'active'
  return <StatusTag tone={tone}>{label(states, value, '未知状态')}</StatusTag>
}
export function Notice({
  resource,
  empty,
  subject = '研究记录',
  compact = false,
}: {
  resource: Resource<unknown>
  empty?: string
  subject?: string
  compact?: boolean
}) {
  return (
    <>
      <ReadStatus
        loading={resource.loading}
        hasData={resource.data !== undefined}
        compact={compact}
      />
      <ReadFeedback
        error={resource.error}
        failure={resource.failure}
        subject={subject}
        hasData={resource.data !== undefined}
        at={resource.at}
        retry={resource.refresh}
        retrying={resource.loading || resource.refreshing}
      />
      {resource.data !== undefined && !resource.error && empty && (
        <p className={css.empty}>{empty}</p>
      )}
    </>
  )
}
