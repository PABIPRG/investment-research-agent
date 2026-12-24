import { actionablePreview } from './strategy-preview.js'
import type { Strategy, StrategyView } from './model.js'

export type StrategyEvolutionProgress = {
  validShadowDays: number
  minimumShadowDays: number
  remainingShadowDays: number
  status: 'waiting' | 'candidate' | 'stopped' | 'derived' | 'ready' | 'unknown'
  reason: string
  derivativeCandidates: number
  derivativeStrategies: Strategy[]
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
  const days = { validShadowDays, minimumShadowDays, remainingShadowDays }
  if (strategy.status === 'candidate') {
    return {
      ...days,
      status: 'candidate',
      reason:
        strategy.universe && !strategy.universe.historical_backtest
          ? '确认起点并开始跟踪后才计算衍生门槛。'
          : '策略完成有效回测、进入跟踪后才计算衍生门槛。',
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (!['active', 'retired', 'rejected'].includes(strategy.status))
    return {
      ...days,
      status: 'unknown',
      reason: '策略状态待核对。',
      derivativeCandidates: 0,
      derivativeStrategies,
    }
  if (strategy.status !== 'active' || strategy.evolve?.state === 'retired') {
    return {
      ...days,
      status: 'stopped',
      reason: '策略已停止或退出验证，不生成新的衍生候选；历史记录仍保留。',
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (remainingShadowDays > 0) {
    return {
      ...days,
      status: 'waiting',
      reason: `已跟踪 ${validShadowDays} 个交易日，再跟踪 ${remainingShadowDays} 个交易日就能评估。`,
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  if (derivativeCandidates.size || derivativeStrategies.length) {
    return {
      ...days,
      status: 'derived',
      reason: derivativeCandidates.size
        ? `建议生成 ${derivativeCandidates.size} 条新策略，等你决定是否应用。`
        : `已产生 ${derivativeStrategies.length} 个衍生策略。`,
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
  }
  return {
    ...days,
    status: 'ready',
    reason: progress?.reason || '已满足日期条件，可进行进化评估；是否调整由本次评估结果决定。',
    derivativeCandidates: 0,
    derivativeStrategies: [],
  }
}
