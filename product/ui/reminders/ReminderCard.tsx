import { AskMandate } from '../references/AskMandate.js'
import type { Reminder } from './model.js'
import css from './Reminder.module.css'
import { useState } from 'react'
import { time } from '../model.js'
export function ReminderCard({
  item,
  count,
  blocked,
  respond,
  visit,
  snooze,
}: {
  item: Reminder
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
      className={css.card}
      data-huohuo-reminder
      aria-label={item.kind === 'test' ? '应用内测试提醒' : '火火提醒'}
    >
      <div className={css.heading}>
        <h2>{item.title}</h2>
        <button type="button" onClick={respond} aria-label="收起这条提醒，事项仍保留">
          ×
        </button>
      </div>
      <div className={css.content} role="status" aria-live="polite" aria-label={item.title}>
        <p>{item.body}</p>
        <small className={css.timestamp}>{time(item.created_at)} 的提醒</small>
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
