import type { StrategyView } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import { actionablePreview } from './strategy-preview.js'
import { appliedEvolution, evolutionResult, strategyStopFact } from './strategy-records.js'

export type RouteState = 'candidate' | 'tracking' | 'watch' | 'stopped'
export type RouteEdge = 'backtest' | 'demote' | 'restore' | 'retire'
export type RouteTransition = {
  edge: Exclude<RouteEdge, 'backtest'>
  from: RouteState
  to: RouteState
}
export type StrategyRouteModel = {
  current?: RouteState
  pending?: RouteTransition
  applied?: RouteTransition
  outdated?: 'stale' | 'expired'
  fact?: 'manual-stop' | 'upgraded'
}
export const routeLabels: Record<RouteState, string> = {
  candidate: '待回测',
  tracking: '跟踪中',
  watch: '观察中',
  stopped: '已停止',
}
function transition(action: any): RouteTransition | undefined {
  if (action.type === 'demote' && action.from === 'active' && action.to === 'watch')
    return { edge: 'demote', from: 'tracking', to: 'watch' }
  if (action.type === 'promote' && action.from === 'watch' && action.to === 'active')
    return { edge: 'restore', from: 'watch', to: 'tracking' }
  if (
    action.type === 'retire' &&
    ['active', 'watch'].includes(action.from) &&
    action.to === 'retired'
  )
    return { edge: 'retire', from: action.from === 'watch' ? 'watch' : 'tracking', to: 'stopped' }
  return undefined
}
/** Only exact, owned action evidence marks a travelled route. Tier changes are not watch recovery. */
export function strategyRoute(view: StrategyView, item: StrategyInventoryItem): StrategyRouteModel {
  const strategy = item.strategy
  const current = Object.hasOwn(routeLabels, item.band) ? (item.band as RouteState) : undefined
  const model: StrategyRouteModel = { current }
  if (!current) return model
  if (current === 'stopped' && strategyStopFact(strategy) === 'manual') {
    model.fact = 'manual-stop'
    return model
  }
  const pending = actionablePreview(view, strategy)
  if (item.outdated) model.outdated = item.outdated
  for (const action of pending?.actions ?? []) {
    if (action.sid !== strategy.id) continue
    const proposed: RouteTransition | undefined =
      action.type === 'promote' &&
      action.from === 'tier1' &&
      action.to === 'tier2' &&
      current === 'watch'
        ? { edge: 'restore' as const, from: 'watch' as const, to: 'tracking' as const }
        : transition(action)
    if (proposed?.from === current) {
      model.pending = proposed
      break
    }
  }
  for (const run of view.runs) {
    const result = evolutionResult(run)
    if (
      typeof result?.preview_token !== 'string' ||
      !result.preview_token ||
      (result.applied !== true && run.result?.evolution_auto_apply?.applied !== true)
    )
      continue
    if (
      !appliedEvolution(run) ||
      !(run.strategy_id === strategy.id || run.subjects?.includes(strategy.id))
    )
      continue
    const actions = (evolutionResult(run)?.actions ?? []).filter(
      (action: any) => action.sid === strategy.id,
    )
    if (!actions.length) continue
    for (const action of actions) {
      const changed = transition(action)
      if (changed?.to === current) model.applied = changed
      if (
        action.type === 'promote' &&
        action.to === 'tier2' &&
        current === 'tracking' &&
        item.upgraded
      )
        model.fact = 'upgraded'
    }
    break
  }
  return model
}

export type RouteBox = { x: number; y: number; width: number; height: number }
export type RouteConnector = {
  id: string
  edge: RouteEdge
  path: string
  label?: string
  labelX?: number
  labelY?: number
  from?: RouteState
}
/** Coordinates follow the measured text nodes; connectors stop at their actual borders. */
export function routeConnectors(
  boxes: Record<RouteState, RouteBox>,
  mobile: boolean,
): RouteConnector[] {
  const c = boxes.candidate,
    t = boxes.tracking,
    w = boxes.watch,
    s = boxes.stopped
  const cx = (box: RouteBox) => box.x + box.width / 2
  const cy = (box: RouteBox) => box.y + box.height / 2
  const right = (box: RouteBox) => box.x + box.width
  const bottom = (box: RouteBox) => box.y + box.height
  const gapX = (right(t) + w.x) / 2
  const routes: RouteConnector[] = [
    {
      id: 'backtest',
      edge: 'backtest',
      path: mobile
        ? `M ${cx(c)} ${bottom(c)} C ${cx(c)} ${bottom(c) + 20} ${cx(t)} ${t.y - 20} ${cx(t)} ${t.y}`
        : `M ${right(c)} ${cy(c)} C ${right(c) + 20} ${cy(c)} ${t.x - 20} ${cy(t)} ${t.x} ${cy(t)}`,
      label: '完成回测',
      labelX: mobile ? cx(c) + 8 : (right(c) + t.x) / 2,
      labelY: mobile ? (bottom(c) + t.y) / 2 + 4 : cy(c) - 10,
    },
    {
      id: 'demote',
      edge: 'demote',
      path: `M ${right(t)} ${cy(t) - 10} C ${gapX} ${cy(t) - (mobile ? 22 : 24)} ${gapX} ${cy(w) - (mobile ? 22 : 24)} ${w.x} ${cy(w) - 10}`,
      label: '降级',
      labelX: gapX,
      labelY: cy(t) - 23,
    },
    {
      id: 'restore',
      edge: 'restore',
      path: `M ${w.x} ${cy(w) + 10} C ${gapX} ${cy(w) + (mobile ? 22 : 23)} ${gapX} ${cy(t) + (mobile ? 22 : 23)} ${right(t)} ${cy(t) + 10}`,
      label: '升级',
      labelX: gapX,
      labelY: cy(t) + (mobile ? 36 : 33),
    },
  ]
  for (const [state, box] of [
    ['tracking', t],
    ['watch', w],
  ] as const) {
    const endX = cx(s) + (state === 'tracking' ? -18 : 18)
    const dropTop = mobile ? 28 : 38
    const dropBottom = mobile ? 20 : 22
    routes.push({
      id: `retire-${state}`,
      edge: 'retire',
      from: state,
      path: `M ${cx(box)} ${bottom(box)} C ${cx(box)} ${bottom(box) + dropTop} ${endX} ${s.y - dropBottom} ${endX} ${s.y}`,
      ...(state === 'watch' ? { label: '评估淘汰', labelX: cx(s), labelY: s.y - 16 } : {}),
    })
  }
  return routes
}
