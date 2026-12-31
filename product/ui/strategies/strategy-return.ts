export type StrategyReturnTarget = {
  strategy: string
  run?: string
  signal?: string
  preview?: string
}
export function strategyReturnTab(target: StrategyReturnTarget | undefined, strategyId: string) {
  if (!target || target.strategy !== strategyId) return undefined
  return target.signal ? 'trades' : target.preview ? 'evolution' : 'overview'
}
