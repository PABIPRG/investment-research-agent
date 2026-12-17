import { actionablePreview, outdatedPreview, adjustmentNotice } from './strategy-preview.js'
export { actionablePreview, ownPreview } from './strategy-preview.js'
import { strategyStopFact } from './strategy-records.js'
import { actionLabels, previewState, type Strategy, type StrategyView } from './model.js'

export type StrategyEvolutionProgress = {
  validShadowDays: number
  minimumShadowDays: number
  remainingShadowDays: number
  status: 'waiting' | 'candidate' | 'stopped' | 'derived' | 'ready' | 'unknown'
  reason: string
  derivativeCandidates: number
  derivativeStrategies: Strategy[]
}

export type StrategyWorkflowBand = 'candidate' | 'tracking' | 'stopped' | 'rejected' | 'unknown'
export type StrategyInventoryItem = {
  strategy: Strategy
  progress: StrategyEvolutionProgress
  band: StrategyWorkflowBand
  riskWarning: boolean
  stateLabel: string
  actionCount: number
  outdated?: 'expired' | 'stale'
  nav: number | null
  returnPct: number | null
  maxDrawdownPct: number | null
  nextAction: string
  nextLabel: string
  runningAction?: string
  statusText: string
  upgraded: boolean
  evaluated: boolean
}
export const strategyWorkflowLabels: Record<StrategyWorkflowBand, string> = {
  candidate: '待回测',
  tracking: '跟踪中',
  stopped: '已停止',
  rejected: '未采用',
  unknown: '状态待核对',
}
export function strategyInventory(view: StrategyView): StrategyInventoryItem[] {
  return view.strategies.map((strategy) => {
    const progress = strategyEvolutionProgress(view, strategy)
    const attribution = (view.attribution?.strategies ?? []).find(
      (item: any) => item?.strategy_id === strategy.id || item?.subjects?.includes(strategy.id),
    )
    const preview = actionablePreview(view, strategy)
    const outdated = outdatedPreview(view, strategy)
    const actionCount = preview?.actions.length ?? 0
    const running = [...(view.background_jobs ?? []), ...view.runs].find(
      (run) =>
        (run.strategy_id === strategy.id ||
          ('subjects' in run &&
            Array.isArray(run.subjects) &&
            run.subjects.includes(strategy.id))) &&
        ['pending', 'running'].includes(run.status),
    )
    const band: StrategyWorkflowBand =
      strategy.status === 'rejected'
        ? 'rejected'
        : strategy.status === 'retired' || strategy.evolve?.state === 'retired'
          ? 'stopped'
          : strategy.status === 'candidate'
            ? 'candidate'
            : strategy.status !== 'active'
              ? 'unknown'
              : 'tracking'
    // Only the applied flag is authoritative. A pending adjustment cannot change this tag.
    const riskWarning = band === 'tracking' && strategy.evolve?.state === 'watch'
    const upgraded = Number(strategy.evolve?.tier) >= 2
    const evaluated = view.runs.some(
      (r) =>
        r.action === 'evolve' &&
        r.status === 'completed' &&
        (r.strategy_id === strategy.id || r.subjects?.includes(strategy.id)),
    )
    const needed = progress.remainingShadowDays > 0 ? 'shadow' : 'evolve'
    const automated =
      view.automation?.enabled &&
      view.automation.strategy_ids.includes(strategy.id) &&
      view.automation.actions.includes(needed)
    let nextAction = 'records'
    if (!running) {
      if (actionCount) nextAction = 'proposal'
      else if (outdated) nextAction = 'evolve'
      else if (band === 'candidate') nextAction = 'backtest'
      else if (!automated && band === 'tracking') nextAction = needed
    }
    const stopFact = band === 'stopped' ? strategyStopFact(strategy) : undefined
    const statusText = running
      ? `正在${actionLabels[running.action] ?? running.action}…`
      : actionCount
        ? adjustmentNotice(preview)
        : outdated
          ? previewState(outdated)
          : band === 'stopped'
            ? stopFact === 'eliminated'
              ? '已淘汰，停止模拟跟踪'
              : stopFact === 'manual'
                ? '已手动停止模拟跟踪'
                : '已停止，原因待核对'
            : band === 'rejected'
              ? '候选未采用'
              : band === 'unknown'
                ? '请核对策略记录'
                : band === 'candidate'
                  ? strategy.mutated_from
                    ? '这条新策略需要单独回测'
                    : '先用历史行情检验规则'
                  : riskWarning
                    ? '保留原来的模拟记录，继续跟踪'
                    : upgraded
                      ? '已升级，继续模拟跟踪'
                      : evaluated
                        ? '已评估，继续模拟跟踪'
                        : progress.remainingShadowDays > 0
                          ? `再跟踪 ${progress.remainingShadowDays} 个交易日就能评估`
                          : automated
                            ? '已满足条件，等待后台评估'
                            : '可以评估了'
    return {
      strategy,
      progress,
      band,
      riskWarning,
      stateLabel: strategyWorkflowLabels[band],
      actionCount,
      outdated,
      upgraded,
      evaluated,
      nextAction,
      nextLabel:
        nextAction === 'records'
          ? running
            ? '查看进度'
            : '查看近期操作'
          : nextAction === 'proposal'
            ? '查看调整'
            : outdated
              ? '重新评估'
              : actionLabels[nextAction],
      runningAction: running?.action,
      statusText,
      nav: Number.isFinite(attribution?.nav) ? attribution.nav : null,
      returnPct: Number.isFinite(attribution?.return_pct) ? attribution.return_pct : null,
      maxDrawdownPct: Number.isFinite(attribution?.max_drawdown_pct)
        ? attribution.max_drawdown_pct
        : null,
    }
  })
}

const bandRank: Record<StrategyWorkflowBand, number> = {
  tracking: 2,
  candidate: 3,
  unknown: 4,
  rejected: 5,
  stopped: 5,
}
const itemRank = (item: StrategyInventoryItem) =>
  item.actionCount > 0 ? 0 : item.riskWarning ? 1 : bandRank[item.band]
export function sortStrategyInventory(items: readonly StrategyInventoryItem[]) {
  return [...items].sort((a, b) => itemRank(a) - itemRank(b))
}

export function filterStrategyInventory(
  items: StrategyInventoryItem[],
  band: StrategyWorkflowBand | 'all',
  query: string,
) {
  const needle = query.trim().toLocaleLowerCase('zh-CN')
  return items.filter((item) => {
    if (band !== 'all' && item.band !== band) return false
    if (!needle) return true
    if (needle === '风险警示') return item.riskWarning
    const haystack = [
      item.strategy.name,
      item.riskWarning ? '风险警示' : '',
      item.progress.reason,
      ...item.strategy.securities.flatMap((security) => [security.code, security.name]),
    ]
      .join(' ')
      .toLocaleLowerCase('zh-CN')
    return haystack.includes(needle)
  })
}

export function strategyEvolutionProgress(
  view: StrategyView,
  strategy: Strategy,
): StrategyEvolutionProgress {
  const progress = (view.pool?.per_strategy ?? []).find(
    (item: any) => item?.strategy_id === strategy.id,
  )
  const attribution = (view.attribution?.strategies ?? []).find((item: any) => {
    return item?.strategy_id === strategy.id || item?.subjects?.includes(strategy.id)
  })
  const value = (candidate: unknown, fallback: number) =>
    typeof candidate === 'number' && Number.isFinite(candidate) ? candidate : fallback
  const minimumShadowDays = Math.max(
    1,
    value(progress?.minimum_shadow_days ?? attribution?.min_days ?? view.pool?.min_days, 5),
  )
  const validShadowDays = Math.max(
    0,
    value(progress?.valid_shadow_days ?? attribution?.days_of_data, 0),
  )
  const remainingShadowDays = Math.max(
    0,
    minimumShadowDays - validShadowDays,
    value(progress?.remaining_shadow_days, minimumShadowDays - validShadowDays),
  )
  const derivativeStrategies = view.strategies.filter((item) => item.mutated_from === strategy.id)
  const previews = [actionablePreview(view, strategy)].filter(Boolean)
  const derivativeCandidates = new Set<string>()
  for (const preview of previews) {
    for (const action of preview.actions ?? []) {
      if (action?.type === 'mutate' && action?.parent === strategy.id) {
        derivativeCandidates.add(String(action.sid ?? action.name ?? derivativeCandidates.size))
      }
    }
  }
  if (strategy.status === 'candidate') {
    return {
      validShadowDays,
      minimumShadowDays,
      remainingShadowDays,
      status: 'candidate',
      reason: '策略完成有效回测、进入跟踪后才计算衍生门槛。',
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (!['active', 'retired', 'rejected'].includes(strategy.status))
    return {
      validShadowDays,
      minimumShadowDays,
      remainingShadowDays,
      status: 'unknown',
      reason: '策略状态待核对。',
      derivativeCandidates: 0,
      derivativeStrategies,
    }
  if (strategy.status !== 'active' || strategy.evolve?.state === 'retired') {
    return {
      validShadowDays,
      minimumShadowDays,
      remainingShadowDays,
      status: 'stopped',
      reason: '策略已停止或退出验证，不生成新的衍生候选；历史记录仍保留。',
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (remainingShadowDays > 0) {
    return {
      validShadowDays,
      minimumShadowDays,
      remainingShadowDays,
      status: 'waiting',
      reason: `已跟踪 ${validShadowDays} 个交易日，再跟踪 ${remainingShadowDays} 个交易日就能评估。`,
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (derivativeCandidates.size || derivativeStrategies.length) {
    return {
      validShadowDays,
      minimumShadowDays,
      remainingShadowDays,
      status: 'derived',
      reason: derivativeCandidates.size
        ? `建议生成 ${derivativeCandidates.size} 条新策略，等你决定是否应用。`
        : `已产生 ${derivativeStrategies.length} 个衍生策略。`,
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  return {
    validShadowDays,
    minimumShadowDays,
    remainingShadowDays,
    status: 'ready',
    reason: progress?.reason || '已满足日期条件，可进行进化评估；是否调整由本次评估结果决定。',
    derivativeCandidates: 0,
    derivativeStrategies: [],
  }
}

export { assetPoolRotationProgress } from './strategy-rotation.js'
