import { StrategyRoute } from './StrategyRoute.js'
import { strategyRoute } from './strategy-route.js'
import type { StrategyView } from './model.js'
import { strategyRuleSummary } from './strategy-records.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import local from './StrategyLifecycle.module.css'
export function StrategyLifecycle({
  item,
  view,
  primary,
}: {
  item: StrategyInventoryItem
  view: StrategyView
  primary: () => void
}) {
  const s = item.strategy
  const active = ['tracking', 'watch'].includes(item.band)
  const first = !item.evaluated && !item.upgraded && item.band !== 'watch'
  const title =
    item.band === 'candidate'
      ? '先检验历史表现'
      : item.band === 'watch'
        ? '观察中，继续跟踪'
        : item.upgraded && active
          ? '已升级，继续跟踪'
          : active && first && !item.progress.remainingShadowDays
            ? '可以评估了'
            : active
              ? '正在模拟跟踪'
              : item.stateLabel
  const description =
    item.runningAction || item.actionCount
      ? item.statusText
      : item.band === 'watch'
        ? '暂停推荐'
        : active && item.progress.remainingShadowDays > 0
          ? `还差 ${item.progress.remainingShadowDays} 个交易日可评估`
          : !active && item.band !== 'candidate'
            ? item.statusText
            : null
  return (
    <section className={local.lifecycle} aria-label="策略生命周期">
      <StrategyRoute model={strategyRoute(view, item)} />
      <div className={local.stateRow}>
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
        </div>
        {item.runningAction ? (
          <button onClick={primary}>查看运行</button>
        ) : (
          item.nextAction !== 'records' && (
            <button data-variant="primary" onClick={primary}>
              {item.nextLabel}
            </button>
          )
        )}
      </div>
      {active && first && item.progress.remainingShadowDays > 0 && (
        <div className={local.trackProgress}>
          <label htmlFor={`progress-${s.id}`}>
            已跟踪 {item.progress.validShadowDays} / {item.progress.minimumShadowDays} 日
          </label>
          <progress
            id={`progress-${s.id}`}
            max={item.progress.minimumShadowDays}
            value={item.progress.validShadowDays}
          />
        </div>
      )}
      {item.band === 'candidate' && (
        <div className={local.rule}>
          <strong>{strategyRuleSummary(s)}</strong>
          {s.rationale && <p>{s.rationale}</p>}
        </div>
      )}
      {item.nextAction === 'records' &&
        !item.runningAction &&
        active &&
        view.automation?.enabled && <p>按后台计划继续运行</p>}
    </section>
  )
}
