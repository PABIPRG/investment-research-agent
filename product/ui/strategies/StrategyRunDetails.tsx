import { instant, type Run, type Strategy } from './model.js'
import { BacktestReport } from './BacktestReport.js'
import {
  dataOrigin,
  marketCoverage,
  marketWindow,
  operationSummary,
  priceAdjustment,
} from './strategy-run.js'
import local from './StrategyDetails.module.css'
import styles from './StrategyRunDetails.module.css'

function MarketSource({ security, source }: { security?: string; source: any }) {
  const provider = source.source && source.source !== 'unknown' ? source.source : '未记录来源'
  return (
    <div>
      <p>
        <strong>{security || source.code || '行情数据'}</strong> · {provider} ·{' '}
        {dataOrigin(source.data_mode)} · {priceAdjustment(source.adjustment)}
      </p>
      <p>
        {marketWindow(source)}
        {marketCoverage(source.gaps)}。
      </p>
      {source.fetched_at && <p>获取时间 {instant(source.fetched_at)}</p>}
    </div>
  )
}

export function StrategyRunDetails({
  strategy,
  runs,
}: {
  strategy: Strategy
  runs: readonly Run[]
}) {
  return (
    <details data-run-history className={local.disclosure}>
      <summary>近期操作记录 · {runs.length} 条</summary>
      <div className={local.disclosureBody}>
        <p className={local.policyNote}>
          {runs.length
            ? '这里只列出所有策略最近 30 次操作中，和这条策略有关的记录。'
            : '所有策略最近的 30 次操作里，没有这条策略的记录。'}
        </p>
        <div>
          {runs.map((r) => {
            const { title, detail } = operationSummary(r, strategy.id, runs)
            const snapshot = r.result?.snapshot
            const evidence = r.evidence ?? []
            return (
              <article className={styles.entry} key={r.id}>
                <div className={styles.line}>
                  <strong>{title}</strong>
                  <time>{instant(r.created_at)}</time>
                </div>
                {detail && <p role={r.error ? 'alert' : undefined}>{detail}</p>}
                {(r.result?.backtest?.condition_analysis || r.result?.backtest?.rolling_oos) && (
                  <details>
                    <summary>查看分段验证与条件对照</summary>
                    <BacktestReport report={r.result.backtest} />
                  </details>
                )}
                {r.result?.backtest?.net && (
                  <details>
                    <summary>查看这次回测的收益和费用</summary>
                    <BacktestReport report={r.result.backtest} />
                  </details>
                )}
                <details>
                  <summary>{evidence.length ? '查看行情来源和记录编号' : '查看记录详情'}</summary>
                  <div className={styles.facts}>
                    {snapshot?.costs?.commission_bps != null && (
                      <p>
                        每次买入或卖出按成交金额的万分之{snapshot.costs.commission_bps}
                        计算模拟佣金。
                      </p>
                    )}
                    {snapshot?.breakpoint_reason && (
                      <p>跟踪起点说明 · {snapshot.breakpoint_reason}</p>
                    )}
                    {evidence.map((ev: any, i: number) => (
                      <MarketSource
                        key={i}
                        source={ev}
                        security={strategy.securities.find((s) => s.code === ev.code)?.name}
                      />
                    ))}
                    {r.result?.backtest?.reason && <p>回测原始说明 · {r.result.backtest.reason}</p>}
                    <p>记录编号 {r.id}</p>
                  </div>
                </details>
              </article>
            )
          })}
        </div>
      </div>
    </details>
  )
}
