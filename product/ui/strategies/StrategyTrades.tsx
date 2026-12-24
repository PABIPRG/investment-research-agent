import { channelLabels, deliveryLabels } from '../notifications/model.js'
import { StatusTag } from '../shared/StatusTag.js'
import { returnClass } from './ReturnValue.js'
import type { StrategySignal } from './model.js'
import local from './StrategyDetails.module.css'

const notificationNotes: Record<string, string> = {
  disabled: '当时没有开启买卖提醒。',
  accepted: '已交给提醒服务，暂时无法确认是否送达。',
  unknown: '暂时无法确认是否发出，请先核对。',
  deferred: '正值免打扰时段，已暂缓发送。',
  pending: '还在准备提醒。',
  no_channel: '当时没有可用的提醒方式。',
  queued: '提醒已排队，暂时无法确认是否送达。',
}
function reminderText(status: string) {
  return notificationNotes[status] ?? deliveryLabels[status] ?? '暂时无法确认是否发送。'
}
const shares = (n: number) => n.toLocaleString('zh-CN', { maximumFractionDigits: 4 })
export function StrategyTrades({
  signals,
  limited,
  returnedSignal,
}: {
  signals: readonly StrategySignal[]
  limited: boolean
  returnedSignal?: string
}) {
  return (
    <section className={local.section} aria-label="模拟交易记录">
      {limited && (
        <p className={local.policyNote}>
          这里只显示所有策略最近 100 笔模拟买卖中，属于这条策略的记录。
        </p>
      )}
      {returnedSignal && !signals.some((s) => s.id === returnedSignal) && (
        <p className={local.feedback}>这次提醒对应的交易不在当前显示的记录中。</p>
      )}
      {!signals.length ? (
        <div className={local.emptyTrades}>
          <strong>近期没有查到这条策略的模拟买卖</strong>
          {!limited && <p>有了模拟成交，就能在这里看到买卖时间、价格和数量。</p>}
        </div>
      ) : (
        <div className={local.signalList}>
          {signals.map((signal) => (
            <article
              key={signal.id}
              className={local.signalRow}
              data-returned-signal={signal.id === returnedSignal || undefined}
              tabIndex={signal.id === returnedSignal ? -1 : undefined}
            >
              {signal.id === returnedSignal && <StatusTag tone="active">本次提醒</StatusTag>}
              <p>
                <strong>
                  {signal.side === 'buy' ? '模拟买入' : '模拟卖出'} {signal.name}
                </strong>{' '}
                · {signal.trade_date} 开盘 {signal.price.toFixed(2)} 元 × {shares(signal.quantity)}{' '}
                股
              </p>
              <small>
                {signal.signal_date} 发出信号 · 持仓从 {shares(signal.before_quantity)} 股变为{' '}
                {shares(signal.after_quantity)} 股
                {signal.realized_pnl != null && Number.isFinite(signal.realized_pnl) && (
                  <>
                    {' · 本次卖出盈亏 '}
                    <span className={returnClass(signal.realized_pnl)}>
                      {signal.realized_pnl.toLocaleString('zh-CN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                        signDisplay: 'exceptZero',
                      })}
                    </span>{' '}
                    元
                  </>
                )}
              </small>
              <details className={local.disclosure}>
                <summary>查看提醒情况</summary>
                <div className={local.disclosureBody}>
                  {signal.notifications.length ? (
                    signal.notifications.map((n, i) => (
                      <div key={i}>
                        {channelLabels[n.channel] ?? '提醒渠道'} · {reminderText(n.status)}
                        {n.detail && (
                          <details>
                            <summary>查看发送详情</summary>
                            {n.detail}
                          </details>
                        )}
                      </div>
                    ))
                  ) : (
                    <p>{reminderText(signal.notification_state)}</p>
                  )}
                </div>
              </details>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
