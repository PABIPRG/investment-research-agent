import panel from '../shared/Panel.module.css'
import page from '../shared/Page.module.css'
import { useRef, type RefObject } from 'react'
import { researchQuestion, securityName } from '../business-model.js'
import business from '../Business.module.css'
import { TableScroll } from '../shared/TableScroll.js'
import { DetailPanel } from '../DetailPanel.js'
import { states, time, type Execution } from '../model.js'
import { Detail } from './ResearchDetail.js'
import { State } from './Resource.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { researchFinding } from '../shared/evidence-display.js'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import type { OnceQueriesModel } from './useOnceQueries.js'
const queryCols: ColKind[] = ['wide', 'status', 'wide', 'metric', 'compact']

function resultText(row: Execution): string {
  if (row.status === 'queued') return '等待开始，完成后显示结论。'
  if (row.status === 'running') return '研究进行中，完成后显示结论。'
  if (row.status === 'cancelled') return '已取消，未生成研究结果。'
  if (row.status === 'interrupted') return '执行中断，可在对话中要求重试。'
  if (row.research_conclusion?.title) return row.research_conclusion.title
  if (row.result?.error) return '研究没有完成，可在详情中查看原因。'
  if (row.result?.judgements?.notable_change) return researchFinding(row.result).title
  return row.result?.summary || '暂无结论'
}

const researchFields = ['对象 / 问题', '状态', '结果 / 限制', '更新时间', '操作']
export function QueryPanel({
  once,
  goChat,
  headingRef,
}: {
  once: OnceQueriesModel
  goChat: () => void
  headingRef: RefObject<HTMLHeadingElement>
}) {
  const {
    names,
    selected,
    setSelected,
    filter,
    cursors,
    setCursors,
    data,
    switching,
    list,
    rows,
    focusHeading,
    changeFilter,
  } = once
  const hasPagination = cursors.length > 0 || Boolean(data?.next_cursor)
  const pagination = (position: string) =>
    hasPagination && (
      <nav
        className={`${business.tools} ${page.pagination}`}
        aria-label={`研究记录翻页（${position}）`}
      >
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
  const openedFrom = useRef<HTMLButtonElement | null>(null)
  const back = () => {
    setSelected(undefined)
    requestAnimationFrame(() => {
      // A tap in WebKit does not always give focus to the button. Only fall
      // back to the list heading if a refresh removed the original record.
      const trigger = openedFrom.current
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
      else headingRef.current?.focus()
    })
  }
  return (
    <>
      <ReadFeedback
        error={list.error}
        failure={list.failure}
        subject="研究记录"
        hasData={data !== undefined}
        at={list.at}
        retry={list.refresh}
        retrying={list.loading || list.refreshing}
      />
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
          <TableScroll
            className={panel.bleed}
            empty={
              list.data &&
              !list.error &&
              !rows.length && (
                <div className={business.empty}>
                  {filter === 'all' ? '还没有一次性研究记录。' : '当前筛选条件下没有研究记录。'}
                  {filter === 'all' ? (
                    <button onClick={goChat}>去对话中发起研究</button>
                  ) : (
                    <button onClick={() => changeFilter('all')}>查看全部</button>
                  )}
                </div>
              )
            }
            busy={switching}
          >
            <table
              data-records="research"
              className={business.table}
              style={{ minWidth: tableMinWidth(queryCols) }}
            >
              <TableCols cols={queryCols} />
              <thead>
                <tr>
                  {researchFields.map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.execution_id}>
                    <td>
                      <ExpandableText
                        text={securityName(
                          row.scope.entity_id,
                          names[row.scope.entity_id.split(':').at(-1)!],
                        )}
                        label="研究对象"
                        lines={1}
                        tone="strong"
                      />
                      <ExpandableText
                        text={researchQuestion(row.question)}
                        label="研究问题"
                        lines={2}
                        tone="muted"
                      />
                      <small>{row.scope.entity_id.split(':').at(-1)}</small>
                    </td>
                    <td data-label={researchFields[1]} data-wide>
                      <State value={row.status} />
                    </td>
                    <td data-label={researchFields[2]} data-wide>
                      <ExpandableText text={resultText(row)} label="研究结果" lines={2} />
                    </td>
                    <td data-label={researchFields[3]}>{time(row.updated_at)}</td>
                    <td data-row-actions>
                      <button
                        onClick={(event) => {
                          openedFrom.current = event.currentTarget
                          setSelected(row.execution_id)
                        }}
                      >
                        详情
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>
      {data && rows.length > 0 && pagination('底部')}
      {selected && (
        <DetailPanel title="一次性研究详情" close={back}>
          <Detail key={selected} id={selected} refresh={0} names={names} />
        </DetailPanel>
      )}
    </>
  )
}
