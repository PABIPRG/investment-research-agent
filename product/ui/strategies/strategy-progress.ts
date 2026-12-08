import type { Strategy, StrategyView } from './model.js'

export type StrategyEvolutionProgress = {
  validShadowDays: number
  minimumShadowDays: number
  remainingShadowDays: number
  status: 'waiting' | 'candidate' | 'stopped' | 'derived' | 'ready'
  reason: string
  derivativeCandidates: number
  derivativeStrategies: Strategy[]
}

export type AssetPoolRotationProgress = {
  lastRebalanceDate: string | null
  nextRotationDays: number | null
  selected: string[]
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
  const minimumShadowDays = value(
    progress?.minimum_shadow_days ?? attribution?.min_days ?? view.pool?.min_days,
    5,
  )
  const validShadowDays = value(progress?.valid_shadow_days ?? attribution?.days_of_data, 0)
  const remainingShadowDays = Math.max(
    0,
    value(progress?.remaining_shadow_days, minimumShadowDays - validShadowDays),
  )
  const derivativeStrategies = view.strategies.filter((item) => item.mutated_from === strategy.id)
  const previews = [view.previews?.[strategy.id], view.preview].filter(Boolean)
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
      reason: '策略尚未完成有效回测，先进入参与验证后才计算衍生门槛。',
      derivativeCandidates: derivativeCandidates.size,
      derivativeStrategies,
    }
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
      reason: `本策略已有 ${validShadowDays} 个有效影子日期，还差 ${remainingShadowDays} 个交易日才进入衍生判定。`,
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
        ? `已生成 ${derivativeCandidates.size} 个衍生候选，等待确认应用。`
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
    reason:
      progress?.reason ||
      '已达到有效影子日期门槛，但当前仍不满足衍生条件；还需核对影子净值、样本外阈值、变异冷却和策略相关性。',
    derivativeCandidates: 0,
    derivativeStrategies: [],
  }
}

export function assetPoolRotationProgress(
  view: StrategyView,
  strategy: Strategy,
  validShadowDays: number,
): AssetPoolRotationProgress {
  const shadow = view.strategy_shadow?.[strategy.id]
  const interval = strategy.asset_pool?.rebalance_days
  const selected =
    shadow?.asset_pool?.latest_rebalance?.selected ?? shadow?.asset_pool?.selected ?? []
  if (!interval || validShadowDays <= 0) {
    return { lastRebalanceDate: null, nextRotationDays: null, selected }
  }
  const elapsedTradingDays = Math.max(0, validShadowDays - 1)
  return {
    lastRebalanceDate: shadow?.asset_pool?.latest_rebalance?.date ?? null,
    nextRotationDays: interval - (elapsedTradingDays % interval),
    selected,
  }
}
