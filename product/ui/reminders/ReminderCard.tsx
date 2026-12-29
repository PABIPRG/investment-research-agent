import { AskMandate } from '../references/AskMandate.js'
import type { Reminder } from './model.js'
import css from './Reminder.module.css'
import emphasis from './Emphasis.module.css'
import { useState } from 'react'
import { time } from '../model.js'
import { levelLabel, reasonLabel } from './emphasis.js'

const pace = { risk: '现在核对', opportunity: '尽快查看', clue: '有空再看' }
const price = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })

export function ReminderCard({
  item,
  cue,
  count,
  blocked,
  respond,
  visit,
  snooze,
}: {
  item: Reminder
  cue?: Reminder['emphasis']
  count: number
  blocked: boolean
  respond: () => void
  visit: () => void
  snooze?: () => Promise<void>
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  return (
    <aside
      className={`${css.card} ${emphasis.graded}`}
      data-huohuo-reminder
      data-reminder-level={cue?.level}
      aria-label={
        item.kind === 'test'
          ? '应用内测试提醒'
          : cue
            ? '火火提醒，' + levelLabel[cue.level] + '，' + pace[cue.level]
            : '火火提醒'
      }
    >
      <div className={css.heading}>
        <div>
          {cue && (
            <div className={emphasis.priority}>
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.65"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {cue.level === 'risk' ? (
                  <path d="M10 2 19 17H1L10 2Zm0 5.5v4m0 2.5v.2" />
                ) : cue.level === 'opportunity' ? (
                  <path d="m10 1 2.4 6.6L19 10l-6.6 2.4L10 19l-2.4-6.6L1 10l6.6-2.4Z" />
                ) : (
                  <path d="M5 3h10v14l-5-3-5 3Z" />
                )}
              </svg>
              <strong>{levelLabel[cue.level]}</strong>
              <span>{pace[cue.level]}</span>
            </div>
          )}
          <h2>{item.title}</h2>
        </div>
        <button type="button" onClick={respond} aria-label="收起这条提醒，事项仍保留">
          ×
        </button>
      </div>
      <div
        className={css.content}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-label={item.title}
      >
        {cue && (cue.reason === 'stop_loss' || cue.reason === 'take_profit') ? (
          <div className={emphasis.facts}>
            <div>
              触发价<strong>{price.format(cue.value)} 元</strong>
            </div>
            <div>
              {reasonLabel[cue.reason]}
              <strong>{price.format(cue.line)} 元</strong>
            </div>
          </div>
        ) : (
          <p>{item.body}</p>
        )}
        <small className={css.timestamp}>
          {cue ? '行情时间 ' + time(cue.source_at) : time(item.created_at) + ' 的提醒'}
        </small>
      </div>
      {blocked && (
        <p className={css.message}>当前有操作窗口，关闭后可查看详情；也可以先收起这条提醒。</p>
      )}
      {error && (
        <p className={css.message} role="alert">
          {error}
        </p>
      )}
      <footer>
        {item.kind === 'attention' && item.mandate_id && item.execution_id && !item.session_id && (
          <AskMandate
            mandate={item.mandate_id}
            execution={item.execution_id}
            disabled={blocked}
            onOpened={respond}
          />
        )}
        <button
          className={
            item.kind === 'attention' && item.mandate_id && item.execution_id && !item.session_id
              ? undefined
              : css.primary
          }
          type="button"
          disabled={blocked}
          onClick={visit}
        >
          {item.kind === 'test'
            ? '查看测试记录'
            : item.kind === 'strategy' || item.kind === 'evolution'
              ? '查看策略与模拟持仓'
              : item.kind === 'attention'
                ? item.session_id
                  ? '查看并回答'
                  : '查看记录'
                : '查看这次提醒'}
        </button>
        <button type="button" onClick={respond}>
          收起
        </button>
        {snooze && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true)
              setError('')
              void snooze()
                .catch(() => setError('暂未确认是否保存，请稍后核对待处理事项。'))
                .finally(() => setBusy(false))
            }}
          >
            1 小时后提醒
          </button>
        )}
        {count > 1 && <small>另有 {count - 1} 条</small>}
      </footer>
    </aside>
  )
}
