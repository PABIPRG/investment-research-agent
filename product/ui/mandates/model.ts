import type { ResearchConclusion } from '../model.js'
import type { ContactRule } from './contact-rule.js'
import type { Evidence, Execution, ResearchResult } from '../model.js'
export type Scope = {
  entity_id: string
  exchange: string
  operation: string
  period?: string
  metric?: string
  basis?: string
}
export type FailureHandling = {
  execution_id: string
  mandate_id: string
  mandate_revision: number
  generation: number
  reason_code: string
  reason: string
  responsibility: 'user' | 'system' | 'unknown'
  impact: string
  next_step: string
  recovery_action: 'retry_baseline' | 'retry_failed' | null
  recovering: boolean
}
export type PriceSnapshot = {
  revision: number
  security: string
  source: string | null
  field: 'price'
  price: number | null
  unit: string | null
  source_at: string | null
  observed_at: string | null
  compared_at: string | null
  delayed: boolean | null
  source_stale: boolean | null
  rule: string
  state: 'met' | 'unmet' | 'unknown'
}
export type ActivityExecution = Pick<
  Execution,
  'execution_id' | 'status' | 'created_at' | 'updated_at' | 'mandate_revision' | 'result'
> & {
  subject_label?: string
  evidence_count?: number | null
  has_uncertain_judgements?: boolean
}
export type MandateView = {
  failure_handling?: FailureHandling | null
  activity_executions?: ActivityExecution[]
  counts?: { research: number; evidence: number; notifications: number }
  active_execution?: boolean
  retryable_execution?: boolean
  display_name?: string
  position_risk?: {
    kind: string
    basis_cost: number
    resolved_price: number
    reason?: string | null
  }
  mandate: { mandate_id: string; current_revision: number; status: string }
  investment_collection?: {
    collection: 'holdings' | 'watchlist'
    mode: 'fixed' | 'dynamic'
    bound_version: number
  } | null
  dependencies?: { hook_type: string; active?: boolean }[]
  schedules?: { enabled?: boolean; next_due_at: string; timezone: string }[]
  generation: number
  requires_comparison_baseline?: boolean
  execution_mode?: 'program_price' | 'research'
  revision: {
    triggers?: { hook_type: string }[]
    goal: string
    scope: Scope
    basis: {
      contact_rule?: ContactRule
      contact_note?: string
      entity_confirmation?: {
        label?: string
        entity_type_code?: string
        identifiers?: { index_code?: string }
      }
    }
    contact_policy?: {
      mode?: string
      reminder_time?: string
      channels?: string[]
      schedule?: { cron?: string; timezone?: string }
    }
  }
  rule_read_only?: boolean
  effective_rule?: ContactRule
  contact_rule_description?: string
  baseline_revision?: number
  baseline: ResearchResult | null
  executions: Execution[]
  evidence: Evidence[]
  decisions?: ContactDecision[]
  results?: {
    job_id: string
    stale: boolean
    evidence_batch_id?: string | null
    structured_result: ResearchResult & { price_snapshot?: PriceSnapshot }
  }[]
  notifications?: any[]
  sources?: any[]
  source_check?: { status: string; detail: string; checked_at?: number } | null
  t_trade?: {
    kind: 'low_buy' | 't_watch'
    watches?: {
      watch_id: string
      mandate_id?: string
      status: string
      detail: string
      surge_percent: number
      window_end: string
    }[]
  }
  source_agreement?: {
    key: string
    status: 'waiting_for_binding' | 'blocked' | 'ready'
    version: number
  }
  monitoring: {
    enabled?: boolean
    interval_seconds?: number
    detail: string
    status?: 'waiting_for_binding' | 'blocked'
    state?: 'open' | 'waiting_open' | 'calendar_unavailable' | 'awaiting_quote'
  }
}
export function mandateCode(view: MandateView) {
  const { basis, scope } = view.revision
  return scope.entity_id.startsWith('INDEX:')
    ? basis?.entity_confirmation?.identifiers?.index_code
    : scope.entity_id.split(':').at(-1)
}

export const statuses: Record<string, string> = {
  tracking: '跟进中',
  waiting_for_binding: '资料源待绑定',
  blocked: '资料源不可用',
  paused: '已暂停',
  ended: '已结束',
  pending_requirements: '待补充',
  queued: '等待研究',
  running: '研究中',
  succeeded: '研究完成',
  failed: '研究失败',
  cancelled: '已撤销',
  interrupted: '研究中断',
}
const sourceReasons: Record<string, string> = {
  provider_timeout: '资料源响应超时',
  provider_failed: '资料源采集失败',
  requested_period_or_metric_not_covered: '来源没有覆盖指定期间或指标',
  requested_value_unavailable: '来源中的指标值缺失或无法作为数值使用',
  requested_metric_ambiguous: '来源对同一指标返回多条记录，口径尚不能确定',
  provider_schema_invalid: '来源返回的资料格式无法核验',
  no_source_records: '来源未返回记录',
  market_source_stale_or_partial: '行情已过期或所需字段缺失，暂不能判断条件',
  market_quote_price_time_or_subject_unavailable:
    '报价价格、单位、证券身份或来源时间无法核验，暂不能判断到价',
  market_source_unavailable: '行情来源暂不可用，系统会按约继续检查',
}
export function sourceReason(reason: string): string {
  return sourceReasons[reason] || reason
}

export function sourceProblem(item: MandateView): string {
  const check = item.source_check
  return check && !['ok', 'collecting'].includes(check.status) ? sourceReason(check.detail) : ''
}

export type ContactDecision = {
  decision_id: string
  research_conclusion?: ResearchConclusion | null
  mandate_revision?: number
  job_id?: string
  condition_result: string
  decision: string
  detail: string
  reason_code: string
  evidence_ref?: string
  created_at?: string
}
