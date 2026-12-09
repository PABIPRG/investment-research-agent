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

export type StrategyWorkflowBand = 'attention' | 'ready' | 'waiting' | 'failed'

export type StrategyInventoryItem = {
  strategy: Strategy
  progress: StrategyEvolutionProgress
  band: StrategyWorkflowBand
  actionCount: number
  positionCount: number
  holdingCount: number
  signalCount: number
  nav: number | null
  returnPct: number | null
  maxDrawdownPct: number | null
  statusText: string
}

export const strategyWorkflowLabels: Record<StrategyWorkflowBand, string> = {
  attention: '需要你处理',
  ready: '已满验证门槛',
  waiting: '正在积累影子',
  failed: '未通过或已停止',
}

function ownPreview(view: StrategyView, strategyId: string) {
  return (
    view.previews?.[strategyId] ??
    (view.preview?.strategy_id === strategyId ? view.preview : undefined)
  )
}

function inventoryStatusText(
  strategy: Strategy,
  progress: StrategyEvolutionProgress,
  actionCount: number,
  holdingCount: number,
  signalCount: number,
) {
  if (strategy.status === 'candidate') return '尚未完成样本内与样本外回测'
  if (actionCount) return `${actionCount} 项进化动作等待确认`
  if (strategy.status === 'retired') return '已停止参与后台验证和信号提醒'
  if (strategy.status === 'rejected') return '候选未采用，不进入影子验证'
  if (strategy.verification_status === 'not_passed') return '样本外验证未达标，排在列表底部'
  if (holdingCount) return `已满门槛 · 当前持有 ${holdingCount} 只证券`
  if (progress.remainingShadowDays > 0) {
    return `还差 ${progress.remainingShadowDays} 个交易日进入进化判定`
  }
  if (signalCount) return `已满门槛 · 已记录 ${signalCount} 条模拟买卖信号`
  return '已满门槛 · 尚无成交信号，净值保持初始值'
}

export function strategyInventory(view: StrategyView): StrategyInventoryItem[] {
  return view.strategies.map((strategy) => {
    const progress = strategyEvolutionProgress(view, strategy)
    const attribution = (view.attribution?.strategies ?? []).find(
      (item: any) => item?.strategy_id === strategy.id || item?.subjects?.includes(strategy.id),
    )
    const preview = ownPreview(view, strategy.id)
    const actionCount = Math.max(progress.derivativeCandidates, preview?.actions?.length ?? 0)
    const positions = (view.strategy_positions ?? []).filter(
      (position) => position.strategy_id === strategy.id,
    )
    const holdingCount = positions.filter((position) => position.status === 'holding').length
    const signalCount = (view.strategy_signals ?? []).filter(
      (signal) => signal.strategy_id === strategy.id,
    ).length
    const failed =
      strategy.status === 'retired' ||
      strategy.status === 'rejected' ||
      strategy.verification_status === 'not_passed'
    const band: StrategyWorkflowBand =
      strategy.status === 'candidate' || actionCount > 0
        ? 'attention'
        : failed
          ? 'failed'
          : progress.remainingShadowDays > 0
            ? 'waiting'
            : 'ready'
    return {
      strategy,
      progress,
      band,
      actionCount,
      positionCount: positions.length,
      holdingCount,
      signalCount,
      nav: Number.isFinite(attribution?.nav) ? attribution.nav : null,
      returnPct: Number.isFinite(attribution?.return_pct) ? attribution.return_pct : null,
      maxDrawdownPct: Number.isFinite(attribution?.max_drawdown_pct)
        ? attribution.max_drawdown_pct
        : null,
      statusText: inventoryStatusText(strategy, progress, actionCount, holdingCount, signalCount),
    }
  })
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
    const haystack = [
      item.strategy.name,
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
