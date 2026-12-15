import { ReturnValue } from './ReturnValue.js'
import { Fragment } from 'react'
import { StrategyLifecycle } from './StrategyLifecycle.js'
import { StrategyPositions } from './StrategyPositions.js'
import { StrategyRoute } from './StrategyRoute.js'
import { StrategyTrend } from './StrategyTrend.js'
import { routeLabels, strategyRoute } from './strategy-route.js'
import { verification, pct, type Strategy, type StrategyView } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import detailsCss from './StrategyDetails.module.css'
import local from './StrategyOverview.module.css'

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
  const shadow = view.strategy_shadow?.[s.id]
  const sinceDate = shadow?.history?.[0]?.date
  const routeModel = strategyRoute(view, item)
  const { applied } = routeModel
  return (
    <>
      <StrategyLifecycle item={item} view={view} primary={primary} route={routeModel} />
      <details
        className={`${detailsCss.disclosure} ${local.routeSection}`}
        open
        data-route-disclosure
      >
        <summary>
          <span className={local.routeTitle}>进化状态</span>
          <span className={local.routeSummary}>
            {applied ? (
              <span className={local.applied}>
                {routeLabels[applied.from]} → {routeLabels[applied.to]} · 已生效
              </span>
            ) : (
              <span className={local.current}>
                {routeModel.current ? `当前${item.stateLabel}` : item.stateLabel}
              </span>
            )}
          </span>
        </summary>
        <StrategyRoute model={routeModel} />
      </details>
      {['tracking', 'watch'].includes(item.band) &&
        ['insufficient', 'not_passed'].includes(s.verification_status) && (
          <p className={local.warningNotice}>
            <span>回测结果：{verification[s.verification_status]}</span>
            <button className={local.inlineLink} onClick={showRules}>
              查看回测
            </button>
          </p>
        )}
      {item.returnPct != null && (
        <div className={local.kpiBlock}>
          <dl className={local.kpiCard}>
            <div className={local.kpi}>
              <dt>模拟收益</dt>
              <dd>
                <ReturnValue value={item.returnPct} />
              </dd>
            </div>
            <div className={local.kpi}>
              <dt>最大回撤</dt>
              <dd>{pct(item.maxDrawdownPct)}</dd>
            </div>
            <div className={local.kpi}>
              <dt>已平仓</dt>
              <dd>{attr?.closed_trades != null ? `${attr.closed_trades} 笔` : '—'}</dd>
            </div>
          </dl>
          {sinceDate && <p className={local.kpiNote}>模拟 · 自 {sinceDate} 起</p>}
        </div>
      )}
      <StrategyTrend shadow={shadow} />
      {parent && (
        <p className={local.relationship}>
          由{' '}
          <button className={local.inlineLink} onClick={() => open(parent.id)}>
            {parent.name}
          </button>{' '}
          衍生 · 独立回测和跟踪
        </p>
      )}
      {s.mutated_from && !parent && (
        <p className={detailsCss.policyNote}>原策略当前不可用，本策略独立回测和跟踪。</p>
      )}
      {item.progress.derivativeStrategies.length > 0 && (
        <div className={local.relationship}>
          衍生策略：
          {item.progress.derivativeStrategies.map((child, index) => (
            <Fragment key={child.id}>
              {index > 0 ? '、' : ''}
              <button className={local.inlineLink} onClick={() => open(child.id)}>
                {child.name}
              </button>
            </Fragment>
          ))}
        </div>
      )}
      {positions.length > 0 && <StrategyPositions strategy={s} positions={positions} />}
    </>
  )
}
