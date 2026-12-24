import { Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { useState } from 'react'
import { time } from '../model.js'
import type { ChangeGroup } from './group-changes.js'
import { channelLabels, deliveryLabels } from '../notifications/model.js'
import type { Change } from './dashboard-model.js'
import css from './Changes.module.css'
import { ShowMore } from '../shared/ShowMore.js'

function receiptView(channel: string, status: string, detail?: string) {
  const name = channelLabels[channel] || '联系渠道'
  let label = deliveryLabels[status] || '状态待核对'
  let hint = ''
  let tone: 'ok' | 'warn' | 'muted' = 'muted'
  if (status === 'delivered') {
    label = channel === 'app' ? '已在当前页面留存' : '已送达'
    hint = channel === 'app' ? '仅在应用内记录，不自动外发企微或邮件' : '目标渠道已接收本次通知'
    tone = 'ok'
  } else if (status === 'accepted') {
    label = '已提交渠道，待回执确认'
    hint = '请到对应渠道确认是否收到'
  } else if (status === 'failed') {
    label = '发送失败'
    hint = '请前往「提醒方式」检查渠道配置并测试'
    tone = 'warn'
  } else if (status === 'unknown') {
    label = '送达结果未知'
    hint = '系统不会自动重发，请先到对应渠道核对'
    tone = 'warn'
  } else if (status === 'deferred') {
    label = '静默时段暂缓'
    hint = '将在免打扰时段结束后按约定处理'
  } else if (['queued', 'retry', 'in_flight'].includes(status)) {
    label = '正在投递'
    hint = '稍后可点击「刷新动态」确认送达结果'
  } else if (status === 'cancelled') {
    label = '已取消发送'
    hint = '本次通知已按规则取消'
  }
  return { name, label, hint: detail ? `${hint ? `${hint}；` : ''}${detail}` : hint, tone }
}

function nextActionHint(row: Change) {
  const hasIssue = row.records.some((r) => ['failed', 'unknown'].includes(r.status))
  if (hasIssue) {
    return '有外部渠道未确认送达：请先到对应渠道核对或前往「提醒方式」检查配置，再回到委托核对触发依据。'
  }
  if (row.mandateId) {
    return '建议先查看触发时的最新行情与资料出处，核对无误后再决定是否调整持仓或修改委托条件。'
  }
  return '可前往「验证与演进」核对策略信号与虚拟仓位变化；系统仅更新研究状态，不会自动下单或修改真实持仓。'
}

export function ChangeList({
  groups,
  visit,
}: {
  groups: readonly ChangeGroup[]
  visit: (mandate: string, decision: string, execution?: string) => void
}) {
  return (
    <div className={css.list}>
      {groups.map((group, i) => (
        <Group key={group.id} group={group} featured={i === 0} visit={visit} />
      ))}
    </div>
  )
}

export function ChangeItem({
  row,
  visit,
  compact = false,
}: {
  row: Change
  visit: (mandate: string, decision: string, execution?: string) => void
  compact?: boolean
}) {
  return (
    <article className={css.event} data-compact={compact || undefined}>
      <EventContent row={row} visit={visit} />
    </article>
  )
}
function Group({
  group,
  featured,
  visit,
}: {
  group: ChangeGroup
  featured: boolean
  visit: (mandate: string, decision: string, execution?: string) => void
}) {
  const [limit, setLimit] = useState(5)
  const row = group.latest
  return (
    <article className={css.event} data-featured={featured || undefined}>
      <EventContent row={row} visit={visit} />
      {group.rows.length > 1 && (
        <details className={css.groupDetails}>
          <summary>
            已读取 {group.rows.length} 条研究记录
            {group.incomplete > 0 && ` · 其中 ${group.incomplete} 条未完成`}
            {group.uncertain > 0 && ` · ${group.uncertain} 条判断待核实`} · 查看记录
          </summary>
          <div className={css.groupRows}>
            {group.rows.slice(0, limit).map((entry) => (
              <article className={css.groupEntry} key={entry.id}>
                <EventContent row={entry} visit={visit} />
              </article>
            ))}
            {group.rows.length > limit && (
              <ShowMore
                label="查看更多记录"
                onMore={() => setLimit((n) => n + 5)}
                remaining={group.rows.length - limit}
              />
            )}
          </div>
        </details>
      )}
    </article>
  )
}
function EventContent({
  row,
  visit,
}: {
  row: Change
  visit: (mandate: string, decision: string, execution?: string) => void
}) {
  const showFullSummary = row.summary.length > 90
  return (
    <>
      <div className={css.head}>
        <div className={css.heading}>
          <span className={css.kind} data-kind={row.kind}>
            {row.kind === 'research' ? '研究结果' : '提醒记录'}
          </span>
          <h3>{row.title}</h3>
        </div>
        <time>{time(row.at)}</time>
      </div>
      <p className={css.summary}>{row.summary}</p>
      {(row.summary.length > 100 || row.records.length > 0) && (
        <details className={css.explanation}>
          <summary>{row.records.length > 0 ? '说明与送达状态' : '展开完整说明'}</summary>
          <div className={css.explanationBody}>
            {showFullSummary && <p className={css.fullSummary}>{row.summary}</p>}
            {row.records.length > 0 && (
              <div className={css.receipts}>
                <strong className={css.detailLabel}>通知送达</strong>
                {row.records.map((r) => {
                  const item = receiptView(r.channel, r.status, r.detail)
                  return (
                    <div className={css.receiptRow} key={`${r.channel}:${r.status}`}>
                      <span className={css.receiptChannel}>{item.name}</span>
                      <Tag
                        tone={
                          item.tone === 'ok'
                            ? 'success'
                            : item.tone === 'warn'
                              ? 'warning'
                              : 'quiet'
                        }
                      >
                        {item.label}
                      </Tag>
                      {item.hint && <span className={css.receiptHint}>{item.hint}</span>}
                    </div>
                  )
                })}
              </div>
            )}
            <div className={css.guidance}>
              <strong className={css.detailLabel}>下一步建议</strong>
              <p>{nextActionHint(row)}</p>
              {row.mandateId && (
                <button
                  type="button"
                  className={css.guidanceAction}
                  onClick={() => visit(row.mandateId, row.decisionId, row.executionId)}
                >
                  去委托核对行情与依据 →
                </button>
              )}
            </div>
          </div>
        </details>
      )}
      <footer>
        <div className={css.footerMeta}>
          {row.evidenceCount !== undefined && (
            <span className={css.tag}>
              {row.evidenceCount > 0 ? `${row.evidenceCount} 条引用依据` : '未附引用依据'}
            </span>
          )}
          {row.warning && <span className={`${css.tag} ${css.warning}`}>{row.warning}</span>}
          <span className={css.source} title={row.source}>
            来自「{row.source}」
          </span>
        </div>
        <button type="button" onClick={() => visit(row.mandateId, row.decisionId, row.executionId)}>
          {row.kind === 'research' ? '查看结果与依据' : '查看提醒与依据'}
        </button>
      </footer>
    </>
  )
}
