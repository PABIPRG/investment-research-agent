import type { StrategyInventoryItem } from './strategy-progress.js'

export type StrategyWorkflowBand =
  | 'candidate'
  | 'tracking'
  | 'pending'
  | 'stopped'
  | 'rejected'
  | 'unknown'
export const strategyWorkflowLabels: Record<StrategyWorkflowBand, string> = {
  candidate: '待回测',
  pending: '待处理',
  tracking: '跟踪中',
  stopped: '已停止',
  rejected: '未采用',
  unknown: '状态待核对',
}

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
