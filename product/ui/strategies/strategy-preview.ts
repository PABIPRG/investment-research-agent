import type { Strategy, StrategyView } from './model.js'
export function ownPreview(view: StrategyView, strategyId: string) {
  return (
    (view.previews?.[strategyId]?.strategy_id === strategyId
      ? view.previews[strategyId]
      : undefined) ?? (view.preview?.strategy_id === strategyId ? view.preview : undefined)
  )
}
export function outdatedPreview(
  view: StrategyView,
  strategy: Strategy,
): 'expired' | 'stale' | undefined {
  const preview = ownPreview(view, strategy.id)
  const status = preview?.preview_status
  if (strategy.status !== 'active' || strategy.evolve?.state === 'retired') return
  if (status !== 'expired' && status !== 'stale') return
  if (
    Array.isArray(preview.actions) &&
    preview.actions.some(
      (action: any) => action?.sid === strategy.id || action?.parent === strategy.id,
    )
  )
    return status
}
export function actionablePreview(view: StrategyView, strategy: Strategy) {
  const preview = ownPreview(view, strategy.id)
  return strategy.status === 'active' &&
    strategy.evolve?.state !== 'retired' &&
    preview?.valid === true &&
    preview?.preview_status === 'pending' &&
    typeof preview.preview_token === 'string' &&
    !!preview.preview_token &&
    Array.isArray(preview.actions) &&
    preview.actions.length > 0
    ? preview
    : undefined
}
export function hasTwoParents(action: any) {
  return (
    action?.type === 'recombine' ||
    (action?.type === 'mutate' && (!!action.parent_b || action.parents?.length > 1))
  )
}
export function evolutionActionLabel(action: any): string {
  if (hasTwoParents(action)) return '组合生成新策略'
  if (action?.type === 'promote') {
    if (action.from === 'watch' && action.to === 'active') return '解除风险警示'
    return action.clears_warning === true ? '升级并解除风险警示' : '升级'
  }
  return (
    (
      {
        demote: '添加风险警示',
        retire: '停止跟踪',
        mutate: '生成新策略',
      } as Record<string, string>
    )[action?.type] ?? '调整'
  )
}
export function adjustmentNotice(preview: any): string {
  const count = preview?.actions?.length ?? 0
  return count === 1
    ? `建议${evolutionActionLabel(preview.actions[0])}，等你决定`
    : `有 ${count} 项调整建议，等你决定`
}
