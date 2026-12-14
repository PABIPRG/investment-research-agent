export const ruleLabels: Record<string, string> = {
  ma_cross: '均线交叉',
  momentum: '动量',
  rsi_reversal: 'RSI 反转',
  breakout: '通道突破',
  bollinger: '布林带',
  volume_breakout: '放量突破',
}
export const participation: Record<string, string> = {
  candidate: '待回测',
  active: '参与验证',
  retired: '已停止',
  rejected: '未采用',
}
export const verification: Record<string, string> = {
  passed: '样本外达标',
  not_passed: '样本外未达标',
  insufficient: '样本不足',
}
export const actionLabels: Record<string, string> = {
  schedule: '更新后台计划',
  accept_suggestion: '保存候选建议',
  recall: '归档召回建议',
  events: '读取策略相关新闻',
  create: '保存策略',
  backtest: '运行回测',
  shadow: '更新模拟跟踪',
  evolve: '评估策略',
  apply: '应用预案',
  retire: '停止验证',
  delete: '删除策略',
  signal_policy: '跟踪设置',
}
export const runLabels: Record<string, string> = {
  pending: '排队中',
  running: '计算中',
  completed: '已完成',
  skipped: '本次无需执行',
  failed: '未完成',
  cancelled: '已停止',
  interrupted: '重启中断',
}
export const defaults: Record<string, Record<string, number>> = {
  ma_cross: { fast: 5, slow: 20 },
  momentum: { n: 10 },
  rsi_reversal: { n: 14, oversold: 30, overbought: 70 },
  breakout: { n: 20 },
  bollinger: { n: 20, k: 2 },
  volume_breakout: { n: 20, vol_mult: 1.5 },
}
export const paramLabels: Record<string, string> = {
  fast: '快均线天数',
  slow: '慢均线天数',
  n: '观察天数',
  oversold: '超卖线',
  overbought: '超买线',
  k: '标准差倍数',
  vol_mult: '成交量倍数',
}
export type Strategy = {
  id: string
  revision: number
  name: string
  kind: string
  plugin_display_name?: string
  plugin_ref?: { package_id: string; version?: string }
  params: Record<string, number>
  definition_version?: number
  rule_semantics?: string
  rule_semantics_version?: string
  engine_version?: string
  cost_model_version?: string
  data_contract_version?: string
  securities: {
    code: string
    name: string
    instrument_key?: string
    attributes?: Record<string, any>
  }[]
  symbols: string[]
  rationale?: string
  asset_pool?: {
    top_n: number
    rebalance_days: number
    ranking_days: number
    weighting: 'equal'
  }
  status: string
  mutated_from?: string
  generation?: number
  legacy_source_id?: string
  evolve?: { state?: string; tier?: number; note?: string }
  verification_status: string
  backtest: any
  execution_policy?: {
    paper_trade: boolean
    signal_notifications: boolean
    evolution_notifications: boolean
    auto_apply_evolution: boolean
  }
  restore?: {
    mode: 'complete' | 'candidate'
    imported_at: string
    shadow_days: number
    evolutions: number
    derived_strategies: number
    positions: number
    signals: number
    legacy_source_id: string
  }
  updated_at: string
}
export type StrategyPosition = {
  strategy_id: string
  symbol: string
  name: string
  status: 'holding' | 'flat'
  quantity: number
  avg_cost: number | null
  last_price: number | null
  market_value: number
  cash: number
  equity: number
  signal_intent: number
  updated_day: string
}
export type StrategySignal = {
  id: string
  strategy_id: string
  strategy_revision: number
  symbol: string
  name: string
  side: 'buy' | 'sell'
  signal_date: string
  trade_date: string
  price: number
  quantity: number
  before_quantity: number
  after_quantity: number
  realized_pnl: number | null
  notification_state: string
  notifications: { channel: string; status: string; detail: string }[]
  created_at: number
}
export const heldPositionCount = (positions?: Pick<StrategyPosition, 'status'>[]) =>
  positions?.filter((position) => position.status === 'holding').length ?? 0
export type StrategyShadowState = {
  date: string
  nav: number | null
  history?: { date: string; nav: number }[]
  asset_pool?: {
    top_n: number
    rebalance_days: number
    ranking_days: number
    weighting: string
    selected?: string[]
    latest_rebalance?: {
      date: string
      signal_date: string
      selected: string[]
      ranking: { symbol: string; score_pct: number }[]
    } | null
  } | null
}
export type LegacyStrategyArchive = {
  shadow_days: { date: string; nav: number | null }[]
  evolutions: {
    id: string
    preview_status: string
    applied_at?: string
    actions: {
      type: string
      parent?: string
      sid?: string
      name?: string
      reason?: string
    }[]
  }[]
}
export type Run = {
  subjects?: string[]
  id: string
  strategy_id: string
  action: string
  status: string
  created_at: number
  updated_at: number
  error?: string
  evidence: any[]
  result: any
}
export type StrategyView = {
  strategies: Strategy[]
  pool: any
  attribution: any
  preview: any
  previews?: Record<string, any>
  state_version: string
  runs: Run[]
  model_note: string
  strategy_positions?: StrategyPosition[]
  strategy_signals?: StrategySignal[]
  legacy_archive?: Record<string, LegacyStrategyArchive>
  strategy_shadow?: Record<string, StrategyShadowState>
  shadow_series?: any[]
  automation?: StrategySchedule & {
    next_at?: number
    updated_at?: number
    default_enrollment?: boolean
  }
  suggestions?: {
    id: string
    status: string
    source_kind: string
    created_at: number
    document: { candidate: Strategy; evidence: any[] }
  }[]
  background_jobs?: {
    id: string
    strategy_id: string
    action: string
    status: string
    updated_at: number
    error?: string
  }[]
  planner_jobs?: { id: string; status: string; updated_at: number; error?: string }[]
}
export type StrategySchedule = {
  revision: number
  enabled: boolean
  daily_time: string
  strategy_ids: string[]
  actions: string[]
  retest_days: number
  lookback_days: number
  event_candidates: boolean
  archive_recall: boolean
}
export type Edit = {
  action: string
  strategy?: Strategy
  token?: string
  poolVersion?: string
  payload?: Record<string, unknown>
  schedule?: StrategySchedule
  strategies?: Strategy[]
}
export const pct = (value: number | null | undefined, signed = false) => {
  if (value == null) return '—'
  const n = Math.abs(value) < 0.005 ? 0 : value
  const prefix = signed && n > 0 ? '+' : ''
  return `${prefix}${n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}
export const instant = (value: number | string | null | undefined) => {
  if (value == null || value === '') return '—'
  const d = new Date(typeof value === 'number' ? value * 1000 : value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN')
}
const previewStates: Record<string, string> = {
  none: '尚无预案',
  pending: '待确认',
  stale: '依据已变化，需重新生成',
  expired: '已过期，需重新生成',
  applied: '已应用',
}
export const previewState = (value: any) => previewStates[value?.preview_status] ?? '状态待核对'
export function resultNotice(result: any, action: string) {
  if (result.run.status === 'skipped')
    return result.run.result?.skipped || '本次按市场环境跳过，未写入模拟收益。'
  if (result.run.status !== 'completed')
    return `${actionLabels[action]}未完成：${result.run.error || '请查看运行记录。'} 已保存的策略与结果保持不变。`
  if (action === 'delete') return '策略已从当前列表删除，后台验证和相关模拟数据已停止。'
  if (result.evolution_auto_apply?.applied) {
    const count = result.evolution_auto_apply.action_count
    return `自进化已完成：程序核验后自动应用 ${count} 项动作，结果通知已写入统一投递队列。`
  }
  if (result.evolution && !result.evolution.actions?.length)
    return result.evolution.data_note || '本次检查已完成，当前没有需要确认的调整动作。'
  if (result.backtest) return result.backtest.reason + '；可以查看样本内外结果与行情依据。'
  const strategySignals = result.signal_loop?.signals ?? []
  if (action === 'shadow' && strategySignals.length) {
    const side = strategySignals[0].side === 'buy' ? '买入' : '卖出'
    return `影子验证已保存；本次形成 ${strategySignals.length} 条${side}模拟信号，策略研究持仓和通知记录已更新。`
  }
  return actionLabels[action] + '已完成，可查看记录与依据。'
}
type RuleLabelStrategy = {
  kind?: string
  plugin_display_name?: string
  plugin_ref?: { package_id?: string }
}
export function ruleLabel(strategy?: RuleLabelStrategy | null): string {
  return (
    ruleLabels[strategy?.kind ?? ''] ??
    strategy?.plugin_display_name ??
    strategy?.plugin_ref?.package_id ??
    strategy?.kind ??
    ''
  )
}
