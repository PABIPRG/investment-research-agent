import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { instant, previewState, runLabels, type StrategyView } from './model.js'
import { strategyRuleSummary, strategyStopFact } from './strategy-records.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import type { StrategyRouteModel } from './strategy-route.js'
import local from './StrategyLifecycle.module.css'

export function OutdatedProposal({
  item,
  primary,
}: {
  item: StrategyInventoryItem
  primary: () => void
}) {
  if (!item.outdated) return null
  return (
    <div className={local.outdated}>
      <span>{previewState(item.outdated)}</span>
      <Button variant={item.runningAction ? 'outline' : 'primary'} onClick={primary}>
        {item.nextLabel}
      </Button>
    </div>
  )
}

export function StrategyLifecycle({
  item,
  view,
  primary,
  route,
}: {
  item: StrategyInventoryItem
  view: StrategyView
  primary: () => void
  route: StrategyRouteModel
}) {
  const s = item.strategy
  const active = ['tracking', 'watch'].includes(item.band)
  const first = !item.evaluated && !item.upgraded && item.band !== 'watch'
  const showTrackBar =
    active &&
    first &&
    item.progress.remainingShadowDays > 0 &&
    !item.runningAction &&
    !item.actionCount
  const automatedReady =
    active &&
    first &&
    !item.progress.remainingShadowDays &&
    item.nextAction === 'records' &&
    !item.runningAction &&
    !item.actionCount
  const stopFact = item.band === 'stopped' ? strategyStopFact(s) : undefined
  const nextRunText = view.automation?.next_at ? ` · 下次 ${instant(view.automation.next_at)}` : ''
  const latest = view.runs.find((r) => r.strategy_id === s.id || r.subjects?.includes(s.id))
  const title =
    item.band === 'candidate'
      ? '先检验历史表现'
      : item.band === 'watch'
        ? '观察中，继续跟踪'
        : item.band === 'stopped'
          ? stopFact === 'manual'
            ? '已手动停止'
            : stopFact === 'eliminated'
              ? '评估淘汰，已停止'
              : '已停止'
          : item.upgraded && active
            ? '已升级，继续跟踪'
            : automatedReady
              ? '已满足评估条件'
              : active && first && !item.progress.remainingShadowDays
                ? '可以评估了'
                : active
                  ? '正在模拟跟踪'
                  : item.stateLabel
  const suggestion =
    route.pending && item.actionCount === 1 && !item.runningAction
      ? {
          restore: '建议升级至跟踪中，待你确认',
          demote: '建议降级至观察中，待你确认',
          retire: '建议停止跟踪，待你确认',
        }[route.pending.edge]
      : undefined
  const description =
    item.runningAction || item.actionCount ? (
      (suggestion ?? item.statusText)
    ) : item.band === 'watch' ? (
      view.automation?.enabled && view.automation.strategy_ids.includes(s.id) ? (
        <>
          暂停推荐 · 按计划跟踪
          {view.automation.next_at && (
            <span className={local.nextRun}>下次 {instant(view.automation.next_at)}</span>
          )}
        </>
      ) : (
        '暂停推荐'
      )
    ) : automatedReady ? (
      `等待后台评估${nextRunText}`
    ) : showTrackBar ? null : !active && item.band !== 'candidate' ? (
      item.statusText
    ) : null
  return (
    <section className={local.lifecycle} aria-label="策略生命周期">
      <div className={local.stateRow}>
        <div>
          <h3>{title}</h3>
          {description && <p>{description}</p>}
          {!active && item.band !== 'candidate' && latest && (
            <p className={local.meta}>
              最近运行：{latest.error || runLabels[latest.status] || '状态待核对'}
            </p>
          )}
        </div>
        {item.outdated ? (
          <OutdatedProposal item={item} primary={primary} />
        ) : item.runningAction ? (
          <Button variant="outline" onClick={primary}>
            查看运行
          </Button>
        ) : item.nextAction === 'records' && !active && item.band !== 'candidate' ? (
          <Button variant="outline" onClick={primary}>
            查看记录
          </Button>
        ) : (
          item.nextAction !== 'records' && (
            <Button variant="primary" onClick={primary}>
              {item.nextLabel}
            </Button>
          )
        )}
      </div>
      {showTrackBar && (
        <div className={local.trackProgress}>
          <div className={local.progressHead}>
            <label htmlFor={`progress-${s.id}`}>
              模拟跟踪 {item.progress.validShadowDays} / {item.progress.minimumShadowDays} 个交易日
            </label>
            <span className={local.meta}>还差 {item.progress.remainingShadowDays} 日</span>
          </div>
          <progress
            id={`progress-${s.id}`}
            max={item.progress.minimumShadowDays}
            value={item.progress.validShadowDays}
          />
          {view.automation?.enabled && (
            <p className={local.meta}>
              后台计划
              {view.automation.next_at
                ? ` · 下次 ${instant(view.automation.next_at)}`
                : ' · 已开启'}
            </p>
          )}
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
        item.band !== 'watch' &&
        !automatedReady &&
        !showTrackBar &&
        view.automation?.enabled && <p className={local.meta}>按后台计划继续运行{nextRunText}</p>}
    </section>
  )
}
