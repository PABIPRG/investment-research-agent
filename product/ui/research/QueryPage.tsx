import { productFetch } from '../transport.js'
import panel from '../shared/Panel.module.css'
import page from '../shared/Page.module.css'
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { mandateName, researchQuestion, securityName } from '../business-model.js'
import business from '../Business.module.css'
import { DetailPanel } from '../DetailPanel.js'
import { read, states, time, type Execution, type ExecutionList } from '../model.js'
import { Detail } from './ResearchDetail.js'
import { State } from './Resource.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { useSnapshot } from '../shared/useSnapshot.js'
import { researchFinding } from '../shared/evidence-display.js'
function resultText(row: Execution): string {
  if (row.status === 'queued') return '等待开始，完成后显示结论。'
  if (row.status === 'running') return '研究进行中，完成后显示结论。'
  if (row.status === 'cancelled') return '已取消，没有可交付结果。'
  if (row.status === 'interrupted') return '执行中断，可在对话中要求重试。'
  if (row.research_conclusion?.title) return row.research_conclusion.title
  if (row.result?.error) return '研究没有完成，可在详情中查看原因。'
  if (row.result?.judgements?.notable_change) return researchFinding(row.result).title
  return row.result?.summary || '尚无可阅读的结论'
}
export function QueryPage({ goChat, switcher }: { goChat: () => void; switcher: ReactNode }) {
  const [names, setNames] = useState<Record<string, string>>({})
  useEffect(() => {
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
          if (x.revision.basis?.entity_confirmation?.label)
            result[x.revision.scope.entity_id.split(':').at(-1)] = mandateName(x)
        setNames(result)
      })
      .catch(() => {})
    return () => abort.abort()
  }, [])
  const [selected, setSelected] = useState<string>()
  const [filter, setFilter] = useState('all')
  const [cursors, setCursors] = useState<string[]>([])
  const before = cursors.at(-1)
  const query = { ...(filter === 'all' ? {} : { status: filter }), ...(before ? { before } : {}) }
  const key = JSON.stringify(query)
  const snapshot = useSnapshot(
    key,
    async (signal) => ({
      key,
      page: await read<ExecutionList>('executions', signal, undefined, query),
    }),
    {
      pollMs: (value) =>
        value.page.executions.some((row) => ['queued', 'running'].includes(row.status))
          ? 3000
          : 60000,
    },
  )
  const current = snapshot.data?.key === key ? snapshot.data.page : undefined
  const switching = !current && !!snapshot.data && !snapshot.error
  const data = current ?? (switching ? snapshot.data?.page : undefined)
  const list = { ...snapshot, data, loading: !data && !snapshot.error }
  const listHeading = useRef<HTMLHeadingElement>(null)
  const rows = data?.executions ?? []
  const focusHeading = () => requestAnimationFrame(() => listHeading.current?.focus())
  const changeFilter = (value: string) => {
    setFilter(value)
    setCursors([])
    focusHeading()
  }
  const pagination = (position: string) => (
    <nav className={business.tools} aria-label={`研究记录翻页（${position}）`}>
      <button
        disabled={!cursors.length || list.loading || list.refreshing || switching}
        onClick={() => {
          setCursors((old) => old.slice(0, -1))
          focusHeading()
        }}
      >
        上一页
      </button>
      <span>
        第 {cursors.length + 1} 页 ·{' '}
        {data ? `本页 ${rows.length} 条` : list.loading ? '正在加载…' : '本页 — 条'}
      </span>
      <button
        disabled={
          !data?.next_cursor || list.loading || list.refreshing || switching || !!list.error
        }
        onClick={() => {
          if (data?.next_cursor) setCursors((old) => [...old, data.next_cursor!])
          focusHeading()
        }}
      >
        下一页
      </button>
    </nav>
  )
  const back = () => {
    setSelected(undefined)
    requestAnimationFrame(() => listHeading.current?.focus())
  }
  return (
    <main className={`${page.surface} ${business.page}`}>
      <header className={`${page.header} ${business.header}`}>
        <div>
          <h1 ref={listHeading} tabIndex={-1}>
            我的委托
          </h1>
          <p className={business.note}>
            {list.at
              ? `最近读取 ${time(list.at)}`
              : list.error
                ? '研究记录暂时无法读取'
                : '正在读取研究记录'}
          </p>
        </div>
        <button disabled={list.loading || list.refreshing} onClick={list.refresh}>
          刷新记录
        </button>
      </header>
      {switcher}

      <ReadFeedback
        error={list.error}
        failure={list.failure}
        subject="研究记录"
        hasData={data !== undefined}
        at={list.at}
        retry={list.refresh}
        retrying={list.loading || list.refreshing}
      />
      <>
        <section className={panel.panel} aria-label="一次性研究记录">
          <div className={panel.toolbar}>
            <div className={page.chips} role="group" aria-label="按研究状态筛选">
              {Object.entries({ all: '全部', ...states }).map(([value, label]) => (
                <button
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => changeFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {pagination('顶部')}
          </div>
          {!data && (
            <ReadStatus loading={list.loading} hasData={false} label="正在加载研究记录…" compact />
          )}
          {data && (
            <div className={`${business.tableWrap} ${panel.bleed}`} aria-busy={switching}>
              <table className={business.table}>
                <thead>
                  <tr>
                    {['对象 / 问题', '状态', '结果 / 限制', '更新时间', '操作'].map((label) => (
                      <th key={label}>{label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.data && !list.error && !rows.length && (
                    <tr>
                      <td colSpan={5} className={business.empty}>
                        {filter === 'all'
                          ? '还没有一次性研究记录。'
                          : '当前筛选条件下没有研究记录。'}
                        {filter === 'all' ? (
                          <button onClick={goChat}>去对话中发起研究</button>
                        ) : (
                          <button onClick={() => changeFilter('all')}>查看全部</button>
                        )}
                      </td>
                    </tr>
                  )}
                  {rows.map((row) => (
                    <tr key={row.execution_id}>
                      <td>
                        <strong>
                          {securityName(
                            row.scope.entity_id,
                            names[row.scope.entity_id.split(':').at(-1)!],
                          )}
                        </strong>
                        <small>{researchQuestion(row.question)}</small>
                        <small>{row.scope.entity_id.split(':').at(-1)}</small>
                      </td>
                      <td>
                        <State value={row.status} />
                      </td>
                      <td>{resultText(row)}</td>
                      <td>{time(row.updated_at)}</td>
                      <td>
                        <button onClick={() => setSelected(row.execution_id)}>详情</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
        {data && rows.length > 0 && pagination('底部')}
      </>
      {selected && (
        <DetailPanel title="一次性研究详情" close={back}>
          <Detail key={selected} id={selected} refresh={0} names={names} />
        </DetailPanel>
      )}
    </main>
  )
}
