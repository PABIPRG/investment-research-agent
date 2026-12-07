import { useEffect, useRef, useState } from 'react'
import type { ActivityProps } from './ActivityDashboard.js'
import type { Change } from './dashboard-model.js'
import type { ConversationRow } from './conversation-model.js'
import {
  historyEntries,
  historyPage,
  historyReceipts,
  type HistoryFilter,
} from './history-model.js'
import { ChangeItem } from './ChangeList.js'
import { ConversationItem } from './ConversationItem.js'
import { markActivitySeen } from './store.js'
import { ReadStatus } from '../shared/ReadStatus.js'
import { ReadFeedback } from '../shared/ReadFeedback.js'
import { ShowMore } from '../shared/ShowMore.js'
import type { ReadFailure } from '../shared/read-failure.js'
import shared from '../shared/Page.module.css'
import panel from '../shared/Panel.module.css'
import css from './History.module.css'
type OlderRecords = {
  available: boolean
  loading: boolean
  disabled: boolean
  failure?: ReadFailure
  load: () => void
}
const filters = {
  all: '全部',
  research: '研究结果',
  reminder: '提醒',
  conversation: '对话',
} as const
export function ActivityHistory({
  active,
  changes,
  conversations,
  ready,
  complete,
  error,
  visit,
  openConversation,
  older,
}: {
  active: boolean
  changes: Change[]
  conversations: ConversationRow[]
  ready: boolean
  complete: boolean
  error: boolean
  /** 向服务端分批读取更早的研究记录；只影响研究结果，入口放在历史列表末页底部。 */
  older?: OlderRecords
} & Pick<ActivityProps, 'visit' | 'openConversation'>) {
  const [filter, setFilter] = useState<HistoryFilter>('all'),
    [requested, setRequested] = useState(0),
    [advance, setAdvance] = useState<{ pages: number; full: boolean }>()
  const heading = useRef<HTMLElement>(null)
  const entries = historyEntries(changes, conversations, filter)
  const page = historyPage(entries, requested)
  const receipts = JSON.stringify(historyReceipts(page.rows))
  useEffect(() => {
    if (active && ready && !error) markActivitySeen(JSON.parse(receipts))
  }, [active, ready, error, receipts])
  const move = (next: number) => {
    setRequested(next)
    heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }
  // 读取更早记录完成后：末页已满则翻到新出现的第一页，未满则新记录直接补在当前页。
  useEffect(() => {
    if (!advance || older?.loading) return
    if (advance.full && page.pages > advance.pages) move(advance.pages)
    setAdvance(undefined)
  }, [advance, older?.loading, page.pages])
  const lastPage = !entries.length || page.page + 1 === page.pages
  const showOlder =
    !!older?.available && ready && lastPage && (filter === 'all' || filter === 'research')
  return (
    <section
      className={`${panel.panel} ${css.root}`}
      aria-label="历史记录"
      id="activity-history-panel"
      tabIndex={-1}
      ref={heading}
    >
      <div className={`${shared.chips} ${css.filters}`} role="group" aria-label="筛选历史记录">
        {Object.entries(filters).map(([key, label]) => (
          <button
            key={key}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(key as HistoryFilter)
              setRequested(0)
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <ReadStatus loading={!ready} hasData={entries.length > 0} label="正在读取历史记录…" compact />
      {(!complete || error) && ready && (
        <p className={css.warning} role="status">
          部分记录还没加载完，下面先显示已获取的内容。
        </p>
      )}
      <div className={css.records} aria-label="本页历史记录" aria-live="polite">
        {page.rows.map((entry) => (
          <div className={css.entry} key={entry.id} data-history-entry={entry.id}>
            {entry.kind === 'change' ? (
              <ChangeItem row={entry.row} visit={visit} compact />
            ) : (
              <ConversationItem row={entry.row} open={openConversation} />
            )}
          </div>
        ))}
        {!entries.length && ready && (
          <div className={css.empty}>
            <h3>
              {error || !complete
                ? '当前没有可展示的历史记录'
                : showOlder
                  ? '已读取范围内暂无历史记录'
                  : filter === 'all'
                    ? '暂无历史记录'
                    : `暂无${filters[filter]}历史`}
            </h3>
            {(error || !complete) && <p>记录读取尚未完成，可点击上方刷新重新核对。</p>}
            {!error && complete && showOlder && <p>还有更早的研究记录，可点击下方分批加载。</p>}
            {filter !== 'all' && (
              <button
                onClick={() => {
                  setFilter('all')
                  setRequested(0)
                }}
              >
                查看全部历史
              </button>
            )}
          </div>
        )}
      </div>
      {entries.length > 0 && (
        <nav className={css.pagination} aria-label="历史记录分页">
          <span>
            {page.page * 5 + 1}–{Math.min((page.page + 1) * 5, page.total)} 条 · 已读取 {page.total}{' '}
            条
          </span>
          <div>
            <button disabled={page.page === 0} onClick={() => move(page.page - 1)}>
              上一页
            </button>
            <span>
              第 {page.page + 1} / {page.pages} 页
            </span>
            <button disabled={page.page + 1 === page.pages} onClick={() => move(page.page + 1)}>
              下一页
            </button>
          </div>
        </nav>
      )}
      {older?.failure && showOlder && (
        <ReadFeedback
          error={older.failure.title}
          failure={older.failure}
          subject="更早的研究记录"
          hasData={true}
          retry={older.load}
          retrying={older.loading}
        />
      )}
      {showOlder && !older.failure && (
        <ShowMore
          label="加载更早的研究记录"
          loadingLabel="正在加载更早的研究记录…"
          loading={older.loading}
          disabled={older.disabled}
          onMore={() => {
            setAdvance({ pages: page.pages, full: page.rows.length === 5 })
            older.load()
          }}
        />
      )}
    </section>
  )
}
