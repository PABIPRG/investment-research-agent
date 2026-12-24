import { useEffect, useState, type ReactNode } from 'react'
import { request } from '../shared/api.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import business from '../Business.module.css'
import type { MandateView } from './model.js'

type Props = {
  current: MandateView
  section: 'research' | 'evidence' | 'notifications' | 'sources' | 'facts'
  target?: string
  locate?: () => void
  children: (view: MandateView) => ReactNode
}
export function HistoryPage(props: Props) {
  return (
    <Pager
      key={[props.current.mandate.mandate_id, props.section, props.target].join(':')}
      {...props}
    />
  )
}
function Pager({ current, section, target, locate, children }: Props) {
  const [cursors, setCursors] = useState<string[]>([])
  const [useTarget, setUseTarget] = useState(true)
  const cursor = cursors.at(-1)
  const params = new URLSearchParams({ id: current.mandate.mandate_id, section })
  if (cursor) params.set('after', cursor)
  else if (target && useTarget) params.set('at', target)
  const path = 'mandate-history?' + params
  const snapshot = useSnapshot(path, async (signal) => ({
    path,
    page: await request<Partial<MandateView> & { next_cursor: string | null }>(
      path,
      undefined,
      signal,
    ),
  }))
  const page = snapshot.data?.path === path ? snapshot.data.page : undefined
  useEffect(() => {
    if (page && !cursor) locate?.()
  }, [page, cursor, locate])
  return (
    <div>
      {snapshot.error && (
        <p role="alert">
          {snapshot.error} <button onClick={snapshot.refresh}>重试这一页</button>
        </p>
      )}
      {!page && !snapshot.error && <p role="status">正在读取记录…</p>}
      {page && children({ ...current, ...page })}
      {(cursors.length > 0 || page?.next_cursor || (target && useTarget)) && (
        <nav className={business.tools} style={{ marginTop: 12 }} aria-label="记录翻页">
          {target && useTarget && (
            <button
              onClick={() => {
                setUseTarget(false)
                setCursors([])
              }}
            >
              回到最新记录
            </button>
          )}
          {cursors.length > 0 && (
            <button onClick={() => setCursors((old) => old.slice(0, -1))}>上一页</button>
          )}
          {page?.next_cursor && (
            <button onClick={() => setCursors((old) => [...old, page.next_cursor!])}>下一页</button>
          )}
        </nav>
      )}
    </div>
  )
}
