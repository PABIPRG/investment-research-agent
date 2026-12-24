import { strategyWorkflowLabels, type StrategyInventoryItem } from './strategy-progress.js'

export const routeLabels = {
  candidate: strategyWorkflowLabels.candidate,
  tracking: strategyWorkflowLabels.tracking,
  stopped: strategyWorkflowLabels.stopped,
}
export type RouteState = keyof typeof routeLabels

export const routeTransitions = {
  backtest: '完成回测',
  evolution: '持续进化',
  stop: '淘汰或手动停止',
}

export function strategyRoute({ band }: StrategyInventoryItem): RouteState | undefined {
  return Object.hasOwn(routeLabels, band) ? (band as RouteState) : undefined
}
