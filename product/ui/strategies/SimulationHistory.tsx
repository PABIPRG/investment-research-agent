import type { AdoptedRoute, Strategy, StrategyView } from './model.js'
import { StrategyTrend } from './StrategyTrend.js'
import details from './StrategyDetails.module.css'
import local from './StrategyOverview.module.css'

function basis(routes: AdoptedRoute[]) {
  return routes
    .map((r) => {
      const kind =
        r.capability === 'trading_calendar'
          ? '交易日历'
          : r.adjustment === 'qfq'
            ? '前复权日线'
            : '未复权日线'
      return kind + ' · ' + r.name + '（' + r.upstream + '）'
    })
    .join('，')
}

export function SimulationHistory({ strategy, view }: { strategy: Strategy; view: StrategyView }) {
  const validation = strategy.backtest?.source_validation
  const records = view.simulation_history?.[strategy.id] ?? []
  if (!validation && !records.length) return null
  return (
    <div className={local.simulations}>
      {validation && (
        <details className={details.disclosure}>
          <summary>上次回测采用的资料</summary>
          <p>
            {validation.from} 至 {validation.through}
          </p>
          <p>{basis(validation.sources)}</p>
        </details>
      )}
      {records.map((record) => {
        const end = record.history.at(-1)
        return (
          <details key={record.trajectory_id} className={details.disclosure}>
            <summary>
              历史模拟 · 第 {record.number} 段 ·{' '}
              {record.through ? '截至 ' + record.through : '截止日待核实'}
            </summary>
            <p>
              {record.reason}。{record.track_from && '起点 ' + record.track_from + '。'}
              本段收益单独计算。
            </p>
            <p>{record.sources.length ? basis(record.sources) : '旧记录缺少已核实的来源。'}</p>
            {end && Number.isFinite(end.nav) && <p>本段末日净值 {end.nav.toFixed(4)}</p>}
            {end && (
              <StrategyTrend shadow={{ date: end.date, nav: end.nav, history: record.history }} />
            )}
          </details>
        )
      })}
    </div>
  )
}
