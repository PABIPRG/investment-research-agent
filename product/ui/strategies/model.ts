import type {
  StrategyPosition,
  StrategySignal,
  StrategyShadowState,
  SimulationHistory,
} from './simulation-model.js'
export * from './simulation-model.js'

export const ruleLabels: Record<string, string> = {
  ma_cross: '均线交叉',
  momentum: '动量',
  rsi_reversal: 'RSI 反转',
  breakout: '通道突破',
  bollinger: '布林带',
  volume_breakout: '放量突破',
  composable: '组合条件',
}
export const participation: Record<string, string> = {
  candidate: '待回测',
  active: '跟踪中',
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
  apply: '确认调整',
  retire: '停止跟踪',
  delete: '删除策略',
  signal_policy: '跟踪设置',
}
export const runLabels: Record<string, string> = {
  pending: '排队中',
  running: '计算中',
  completed: '已完成',
  skipped: '本次无需执行',
  failed: '未完成',
  cancelled: '本次操作已取消',
  interrupted: '处理中断',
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
  universe?: {
    query: string
    canonical_name: string
    universe_id: string
    source: string
    source_url: string
    as_of: string
    fetched_at?: string
    snapshot_kind: string
    historical_backtest: boolean
    future_shadow: boolean
    member_count: number
    source_member_count?: number
    excluded_members?: { code: string; name: string; reason: string }[]
    members_sha256: string
    notice: string
    valid_from?: string
    valid_to?: string
  }
  symbols: string[]
  rationale?: string
  rule?: {
    timeframe?: string
    execution?: { commission_bps: number; sell_tax_bps: number; slippage_bps: number }
    [key: string]: unknown
  }
  rule_description?: string
  asset_pool?: {
    top_n: number
    rebalance_days: number
    ranking_days: number
    weighting: 'equal'
  }
  status: string
  mutated_from?: string
  gene?: { meta?: { parent_a?: string; parent_b?: string } }
  generation?: number
  legacy_source_id?: string
  evolve?: { state?: string; tier?: number; note?: string }
  verification_status: string
  auto_shadow?: boolean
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
  simulation_history?: Record<string, SimulationHistory[]>
  shadow_series?: any[]
  automation?: StrategySchedule & {
    source_status?: 'waiting_for_binding'
    source_members?: Record<string, 'waiting_for_binding' | 'ready' | 'blocked'>
    source_issues?: Record<
      string,
      {
        status:
          | 'ready'
          | 'unbound'
          | 'unavailable'
          | 'missing_permission'
          | 'background_off'
          | 'not_enrolled'
          | 'waiting_for_binding'
          | 'blocked'
        reason?: string
        recover?: 'bind' | 'manage' | 'configure' | 'enable' | 'enroll'
      }
    >
    source_actions?: StrategySchedule['actions']
    simulation_members?: Record<string, 'backtest' | 'confirm' | 'active'>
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
  adjustments?: import('./strategy-adjustment.js').Adjustment[]
  poolVersion?: string
  payload?: Record<string, unknown>
  schedule?: StrategySchedule
  backtestsOnly?: boolean
  strategies?: Strategy[]
}
export { pct } from './strategy-metrics.js'
export const instant = (value: number | string | null | undefined) => {
  if (value == null || value === '') return '—'
  const d = new Date(typeof value === 'number' ? value * 1000 : value)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN')
}
const previewStates: Record<string, string> = {
  none: '没有调整建议',
  pending: '等你决定',
  stale: '评估数据有变化',
  expired: '建议已过期',
  applied: '已生效',
}
export const previewState = (status: string) => previewStates[status] ?? '状态待核对'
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
