import { StatusTag } from '../shared/StatusTag.js'
import { returnClass } from './ReturnValue.js'
import type { StrategySignal } from './model.js'
import local from './StrategyDetails.module.css'

export function StrategyTrades({
  signals,
  returnedSignal,
}: {
  signals: readonly StrategySignal[]
  returnedSignal?: string
}) {
  return (
    <section className={local.section} aria-label="模拟交易记录">
      {!signals.length ? (
        <div className={local.emptyTrades}>
          <strong>尚无模拟成交</strong>
          <p>跟踪期间产生的模拟买卖会列在这里</p>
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
                  {signal.side === 'buy' ? '买入' : '卖出'} {signal.name}
                </strong>{' '}
                · {signal.trade_date} 开盘 {signal.price.toFixed(2)} 元 ×{' '}
                {signal.quantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 股
              </p>
              <small>
                信号日 {signal.signal_date} · 持仓 {signal.before_quantity.toFixed(4)} →{' '}
                {signal.after_quantity.toFixed(4)} 股
                {signal.realized_pnl != null && Number.isFinite(signal.realized_pnl) && (
                  <>
                    {' · 已实现 '}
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
                <summary>通知记录</summary>
                <div className={local.disclosureBody}>
                  {signal.notifications.length ? (
                    signal.notifications.map((n, i) => (
                      <p key={i}>
                        {n.channel} · {n.status} {n.detail}
                      </p>
                    ))
                  ) : (
                    <p>{signal.notification_state}</p>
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
