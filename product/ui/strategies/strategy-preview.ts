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
export function adjustmentNotice(preview: any): string {
  const count = preview?.actions?.length ?? 0
  const label =
    count === 1
      ? (
          {
            promote: '建议升级',
            demote: '建议转为观察',
            retire: '建议停止',
            mutate: '建议生成新候选',
          } as Record<string, string>
        )[preview.actions[0]?.type]
      : undefined
  return label ? `${label}，待你确认` : `有 ${count} 项调整待确认`
}
