import type { Strategy, StrategyView } from './model.js'

export function assetPoolRotationProgress(
  view: StrategyView,
  strategy: Strategy,
  validShadowDays: number,
) {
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
