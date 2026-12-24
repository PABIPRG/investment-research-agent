import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { instant, previewState } from './model.js'
import { strategyRuleSummary } from './strategy-records.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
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
  nextRun,
  primary,
  hasRecords,
}: {
  item: StrategyInventoryItem
  nextRun?: number
  primary: () => void
  hasRecords: boolean
}) {
  const s = item.strategy
  const { remainingShadowDays, validShadowDays, minimumShadowDays } = item.progress
  const tracking = item.band === 'tracking'
  const showTrackBar =
    tracking &&
    !hasRecords &&
    !item.riskWarning &&
    !item.upgraded &&
    remainingShadowDays > 0 &&
    !item.runningAction &&
    !item.actionCount
  const actionable = item.nextAction !== 'records' || item.runningAction || !tracking
  if (!showTrackBar && !actionable) return null
  return (
    <section className={local.lifecycle} aria-label="策略操作">
      <div className={local.stateRow}>
        {item.band === 'candidate' ? (
          <div className={local.rule}>
            <strong>{strategyRuleSummary(s)}</strong>
            {s.rationale && <p>{s.rationale}</p>}
          </div>
        ) : item.band === 'pending' ? null : item.runningAction || item.actionCount ? (
          <div>{item.statusText}</div>
        ) : showTrackBar ? (
          <div className={local.trackProgress}>
            <label htmlFor={`progress-${s.id}`}>
              模拟跟踪 {validShadowDays} / {minimumShadowDays} 个交易日
            </label>
            <progress id={`progress-${s.id}`} max={minimumShadowDays} value={validShadowDays} />
            {nextRun != null && <span className={local.meta}>下次 {instant(nextRun)}</span>}
          </div>
        ) : null}
        {item.outdated ? (
          <OutdatedProposal item={item} primary={primary} />
        ) : (
          actionable && (
            <Button
              variant={item.nextAction === 'records' ? 'outline' : 'primary'}
              onClick={primary}
            >
              {item.nextLabel}
            </Button>
          )
        )}
      </div>
    </section>
  )
}
