import { StrategyLifecycle } from './StrategyLifecycle.js'
import { StrategyPositions } from './StrategyPositions.js'
import { StrategyTrend } from './StrategyTrend.js'
import { verification, pct, runLabels, type Strategy, type StrategyView } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import local from './StrategyDetails.module.css'
export function StrategyOverview({
  strategy: s,
  view,
  item,
  primary,
  open,
  showRules,
}: {
  strategy: Strategy
  view: StrategyView
  item: StrategyInventoryItem
  primary: () => void
  showRules: () => void
  open: (id: string) => void
}) {
  const parent = view.strategies.find((p) => p.id === s.mutated_from)
  const positions = (view.strategy_positions ?? []).filter((p) => p.strategy_id === s.id)
  const attr = view.attribution?.strategies?.find((p: any) => p.strategy_id === s.id)
  const latest = view.runs.find((r) => r.strategy_id === s.id || r.subjects?.includes(s.id))
  return (
    <>
      {parent && (
        <p className={local.relationship}>
          由 <button onClick={() => open(parent.id)}>{parent.name}</button> 衍生 · 独立回测和跟踪
        </p>
      )}
      {s.mutated_from && !parent && <p>原策略当前不可用，本策略独立回测和跟踪。</p>}
      <StrategyLifecycle item={item} view={view} primary={primary} />
      {['tracking', 'watch'].includes(item.band) &&
        ['insufficient', 'not_passed'].includes(s.verification_status) && (
          <p className={local.feedback}>
            回测结果：{verification[s.verification_status]}{' '}
            <button onClick={showRules}>查看回测</button>
          </p>
        )}
      {item.returnPct != null && (
        <dl className={local.kpiGrid}>
          <div className={local.kpi}>
            <dt>模拟收益</dt>
            <dd
              title={pct(item.returnPct, true)}
              data-tone={
                item.returnPct == null
                  ? 'empty'
                  : item.returnPct > 0
                    ? 'positive'
                    : item.returnPct < 0
                      ? 'negative'
                      : 'neutral'
              }
            >
              {pct(item.returnPct, true)}
            </dd>
          </div>
          <div className={local.kpi}>
            <dt>最大回撤</dt>
            <dd title={pct(item.maxDrawdownPct)}>{pct(item.maxDrawdownPct)}</dd>
          </div>
          <div className={local.kpi}>
            <dt>已平仓</dt>
            <dd>{attr?.closed_trades ?? '—'} 笔</dd>
          </div>
        </dl>
      )}
      <StrategyTrend shadow={view.strategy_shadow?.[s.id]} />
      {s.rationale && item.band !== 'candidate' && <p>{s.rationale}</p>}
      {item.progress.derivativeStrategies.length > 0 && (
        <div className={local.relationship}>
          衍生策略：
          {item.progress.derivativeStrategies.map((child) => (
            <button key={child.id} onClick={() => open(child.id)}>
              {child.name}
            </button>
          ))}
        </div>
      )}
      {positions.length > 0 && <StrategyPositions strategy={s} positions={positions} />}
      {['stopped', 'rejected', 'unknown'].includes(item.band) && (
        <p>
          {latest && `最近运行：${latest.error || runLabels[latest.status] || '状态待核对'} `}
          <button onClick={primary}>查看记录</button>
        </p>
      )}
    </>
  )
}
