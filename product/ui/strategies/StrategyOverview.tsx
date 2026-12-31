import verdictStyle from './Verdict.module.css'
import { ReturnValue } from './ReturnValue.js'
import { Button, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { recentEvolution } from './strategy-evolution.js'
import type { EvolutionRecords } from './useEvolutionRecords.js'
import { StrategyLifecycle } from './StrategyLifecycle.js'
import { StrategyPositions } from './StrategyPositions.js'
import { StrategyRoute } from './StrategyRoute.js'
import { StrategyTrend } from './StrategyTrend.js'
import { SimulationHistory } from './SimulationHistory.js'
import { strategyRoute } from './strategy-route.js'

import { pct, type Strategy, type StrategyView } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import detailsCss from './StrategyDetails.module.css'
import local from './StrategyOverview.module.css'

export function StrategyOverview({
  strategy: s,
  view,
  item,
  primary,
  evolution,
  showHistory,
  showRules,
}: {
  strategy: Strategy
  view: StrategyView
  item: StrategyInventoryItem
  primary: () => void
  showRules: () => void
  evolution: EvolutionRecords
  showHistory: () => void
}) {
  const positions = (view.strategy_positions ?? []).filter((p) => p.strategy_id === s.id)
  const attr = view.attribution?.strategies?.find((p: any) => p.strategy_id === s.id)
  const shadow = view.strategy_shadow?.[s.id]
  const sinceDate = shadow?.history?.[0]?.date
  const current = strategyRoute(item)
  const { records, error, retry } = evolution
  const scheduled = !!(
    !item.waitingForSource &&
    (!view.automation?.source_members || item.simulation === 'active') &&
    view.automation?.enabled &&
    view.automation.strategy_ids.includes(s.id) &&
    view.automation.actions.includes('shadow')
  )
  const latest = records?.events[0]
  const inlineProposal = item.nextAction === 'proposal' && !error && !!records && !records.total
  const recent = recentEvolution(item, latest, scheduled)
  const label =
    s.universe && !s.universe.future_shadow
      ? '历史回测'
      : item.band === 'pending'
        ? '模拟跟踪'
        : item.band === 'stopped' && s.evolve?.state !== 'retired'
          ? '停止原因'
          : latest || item.band === 'stopped'
            ? '最近进化'
            : item.riskWarning || item.upgraded
              ? '当前情况'
              : '下一步'
  return (
    <>
      <div className={local.routePanel}>
        <div className={local.latest} role="status">
          <strong className={verdictStyle.result} data-verdict={item.verdict}>
            历史回测 · {item.verdict}
          </strong>
          <span>
            {item.explanation}{' '}
            {s.backtest?.ran_at && '报告时间 ' + new Date(s.backtest.ran_at).toLocaleString()}
          </span>
        </div>
        <details
          className={`${detailsCss.disclosure} ${local.routeSection}`}
          open
          data-route-disclosure
        >
          <summary>
            <span className={local.routeTitle}>策略状态</span>
            <span className={local.current}>
              {current ? `当前${item.stateLabel}` : item.stateLabel}
            </span>
          </summary>
          {s.universe ? (
            <div className={local.latest}>
              <span>{s.universe.historical_backtest ? '历史名单' : '当前名单'}</span>
              <span>
                {s.universe.historical_backtest
                  ? `可回测区间为 ${s.universe.valid_from} 至 ${s.universe.valid_to}`
                  : `仅跟踪 ${s.universe.as_of} 后的行情`}
              </span>
            </div>
          ) : (
            <StrategyRoute
              current={current}
              evolved={!!latest || item.riskWarning || item.upgraded}
            />
          )}
        </details>
        <div className={local.latest} data-latest-evolution aria-live="polite">
          <span>{inlineProposal ? '调整建议' : label}</span>
          <span>{inlineProposal ? item.statusText : recent}</span>
          {error ? (
            <button className={local.history} onClick={retry}>
              重新读取进化记录
            </button>
          ) : records?.total ? (
            <button className={local.history} data-open-history onClick={showHistory}>
              查看进化记录（{records.total}）<IconChevronRightOutlineRegular size={14} />
            </button>
          ) : inlineProposal ? (
            <Button variant="primary" onClick={primary}>
              查看调整
            </Button>
          ) : (
            <span>{records ? '暂无进化记录' : '正在读取进化记录…'}</span>
          )}
        </div>
      </div>
      {!inlineProposal && (
        <StrategyLifecycle
          item={item}
          primary={primary}
          hasRecords={!!latest}
          nextRun={scheduled ? view.automation?.next_at : undefined}
        />
      )}
      {(!s.universe || s.universe.historical_backtest) &&
        (item.band === 'tracking' || item.band === 'pending') &&
        s.backtest?.out_of_sample && (
          <p className={local.warningNotice}>
            <span>最近保存的历史报告</span>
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
          {sinceDate && <p className={local.kpiNote}>下方曲线从 {sinceDate} 开始显示</p>}
        </div>
      )}
      <StrategyTrend shadow={shadow} />
      <SimulationHistory strategy={s} view={view} />
      {positions.length > 0 && <StrategyPositions strategy={s} positions={positions} />}
    </>
  )
}
