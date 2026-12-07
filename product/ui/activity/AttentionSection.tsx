import { AskMandate } from '../references/AskMandate.js'
import type { Attention } from './dashboard-model.js'
import type { ConversationRow } from './conversation-model.js'
import css from './Attention.module.css'
import { useState } from 'react'
import { attentionTarget, respondAttention, type AttentionItem } from '../reminders/attention.js'
import { channelLabels, deliveryLabels } from '../notifications/model.js'
import { ShowMore } from '../shared/ShowMore.js'
export function AttentionSection({
  conversations,
  mandates,
  certain,
  stale,
  loading,
  openConversation,
  visit,
  items,
}: {
  conversations: ConversationRow[]
  mandates: Attention[]
  certain: boolean
  stale: boolean
  loading: boolean
  openConversation: (id: string) => void
  visit: (mandate: string, decision: string) => void
  items?: AttentionItem[]
}) {
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(''),
    [confirm, setConfirm] = useState(''),
    [limit, setLimit] = useState(6)
  const unsynced = items
    ? conversations.filter((r) => !items.some((item) => item.session_id === r.id))
    : []
  const rows = (
    items
      ? items.map((r) => ({
          id: r.id,
          title: r.title,
          detail:
            r.source_available === false
              ? '原对话状态暂未核对，可回到原对话查看。'
              : r.snooze_until && r.snooze_until > Date.now() / 1000
                ? `${r.body} 已安排 ${new Date(r.snooze_until * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 再提醒。`
                : r.body,
          source: r.session_id ? '原对话' : '持续跟进',
          action: r.session_id ? '查看并回答' : '查看记录',
          blocked: stale,
          run: () => {
            void respondAttention(r.id, 'view').catch(() =>
              setError('查看状态暂未保存，事项仍保留。'),
            )
            const a = document.createElement('a')
            a.href = attentionTarget(r)
            document.body.append(a)
            a.click()
            a.remove()
          },
        }))
      : [
          ...conversations.map((r) => ({
            id: r.id,
            blocked: false,
            title: `${r.label}：等待你的回答或确认`,
            source: r.rootLabel,
            detail:
              r.kind === 'child'
                ? `请回到所属对话「${r.rootLabel}」处理。`
                : '火火正在等待你的选择，请回到原对话查看具体问题。',
            action: '查看并回答',
            run: () => openConversation(r.rootId),
          })),
          ...mandates.map((r) => ({
            ...r,
            source: r.source,
            blocked: stale,
            run: () => visit(r.mandateId, ''),
          })),
        ]
  ).concat(
    unsynced.map((r) => ({
      id: r.id,
      title: `${r.label}：等待你的回答或确认`,
      detail: '原对话仍在等待你的选择，提醒状态正在同步。',
      source: r.rootLabel,
      action: '查看并回答',
      blocked: false,
      run: () => openConversation(r.rootId),
    })),
  )
  if (!rows.length) {
    if (certain) return null
    return (
      <div className={css.quiet} role="status">
        <span>
          {loading ? '正在核对需要你处理的事项…' : '部分状态待核对，暂不能确认是否有待处理事项'}
        </span>
      </div>
    )
  }
  const content = (row: (typeof rows)[number]) => {
    const item = items?.find((item) => item.id === row.id)
    return (
      <article className={css.attentionRow} key={row.id} data-attention-id={row.id}>
        <div className={css.copy}>
          <h3 title={row.title}>{row.title}</h3>
          <p className={css.preview}>{row.detail}</p>
        </div>
        <div className={css.actions} role="group" aria-label={`${row.title}的操作`}>
          {item?.mandate_id && item.execution_id && !item.session_id && (
            <AskMandate
              mandate={item.mandate_id}
              execution={item.execution_id}
              disabled={row.blocked || !!busy || !!confirm}
            />
          )}
          <button
            className={
              item?.mandate_id && item.execution_id && !item.session_id
                ? css.auxiliary
                : css.primary
            }
            data-variant={
              item?.mandate_id && item.execution_id && !item.session_id ? undefined : 'primary'
            }
            disabled={row.blocked || !!busy || !!confirm}
            onClick={row.run}
          >
            {row.action}
          </button>
          {item && row.id.startsWith('ATN_') && (
            <>
              <button
                className={css.auxiliary}
                disabled={!!busy || stale || !!confirm}
                onClick={() => {
                  setBusy(row.id)
                  setError('')
                  void respondAttention(row.id, 'snooze')
                    .catch(() => setError('稍后提醒是否保存暂未确认，请刷新核对。'))
                    .finally(() => setBusy(''))
                }}
              >
                1 小时后提醒
              </button>
              {!item.session_id && (
                <button
                  className={css.auxiliary}
                  disabled={!!busy || stale || !!confirm}
                  onClick={() => setConfirm(row.id)}
                >
                  忽略此项
                </button>
              )}
            </>
          )}
        </div>
        <div className={css.context}>
          <small className={css.source}>
            {['原对话', '持续跟进'].includes(row.source)
              ? `来自${row.source}`
              : `来自「${row.source}」`}
          </small>
          <details className={css.details}>
            <summary>
              说明与送达{item?.deliveries?.length ? ` · ${item.deliveries.length} 个渠道` : ''}
            </summary>
            <div className={css.expanded}>
              <p>{row.title}</p>
              <p>{row.detail}</p>
              {item?.deliveries?.map((d, index) => (
                <small key={`${d.channel}:${index}`} className={css.source}>
                  {channelLabels[d.channel] || '提醒渠道'} ·{' '}
                  {deliveryLabels[d.status] || '状态待核对'}
                </small>
              ))}
            </div>
          </details>
        </div>
        {confirm === row.id && (
          <div className={css.confirm} role="group" aria-label="确认忽略此项">
            <p>忽略后不再提醒此项，原研究和记录会保留。</p>
            <div className={css.actions}>
              <button
                disabled={!!busy}
                onClick={() => {
                  setBusy(row.id)
                  void respondAttention(row.id, 'ignore')
                    .then(() => setConfirm(''))
                    .catch(() => setError('忽略操作暂未确认，请刷新核对。'))
                    .finally(() => setBusy(''))
                }}
              >
                确认忽略
              </button>
              <button disabled={!!busy} onClick={() => setConfirm('')}>
                取消
              </button>
            </div>
          </div>
        )}
      </article>
    )
  }
  return (
    <section className={css.attention} aria-label="需要你处理">
      <div className={css.attentionLabel}>
        需要你处理 <span>{certain ? rows.length : `至少 ${rows.length}`} 项</span>
      </div>
      {error && <p role="alert">{error}</p>}
      {stale && (
        <p role="status" className={css.warning}>
          委托资料可能过期，请先刷新，再处理相关事项。
        </p>
      )}
      <div className={css.rows} data-count={Math.min(rows.length, limit)}>
        {rows.slice(0, limit).map(content)}
      </div>
      {rows.length > limit && (
        <ShowMore
          label="查看更多待处理事项"
          onMore={() => setLimit((n) => n + 6)}
          remaining={rows.length - limit}
          unit="项"
        />
      )}
    </section>
  )
}
