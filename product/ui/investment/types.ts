import { time } from '../model.js'
export type InvestmentIdentity = {
  entity_id?: string
  instrument_key?: string | null
  identity_version?: string
  identity_status?: string
  asset_type?: string
  exchange?: string
  currency?: string
}
export type Position = InvestmentIdentity & {
  quantity_unit?: '股' | '份'
  ticker: string
  name?: string
  display_name?: string | null
  name_source?: string
  quantity: number
  cost_price: number | null
  position_time?: string
}
export type Watch = InvestmentIdentity & {
  ticker: string
  name: string
  display_name?: string | null
  reason: string
  added_at: string
}
export type Trade = InvestmentIdentity & {
  name?: string
  display_name?: string | null
  name_source?: string
  quantity_unit?: '股' | '份'
  request_id: string
  ticker: string
  side: string
  quantity: number
  price: number
  fees: number
  traded_at: string
  recorded_at: string
  affects_holdings: boolean
  voided?: boolean
  revision_no?: number
}
export type Correction = {
  ticker: string
  name?: string
  recorded_at: string
  before?: Position
  after?: Position
  reason: string
}
export type Revision = {
  previous: Trade
  amended: Partial<Trade> | null
  revision_no: number
  revised_at: string
  reason: string
}
export type Facts = {
  position_risk?: import('./position-risk-model.js').PositionRiskView
  risk_policy?: RiskPolicy | null
  risk_profile?: RiskProfile | null
  risk_profile_history?: RiskProfile[]
  risk_questionnaire?: Record<'quick' | 'full', RiskQuestion[]>
  version: number
  status: string
  holdings_status: string
  watchlist_status: string
  updated_at: string | null
  holdings: Position[]
  watchlist: Watch[]
  trades: Trade[]
  revisions: Revision[]
  corrections: Correction[]
}
export type RiskQuestion = { qid: string; title: string; options: string[] }
export type RiskProfile = {
  statement?: string
  method?: string
  profile?: string
  inferred_profile?: string
  manual_adjust?: { risk_tolerance: number; horizon_years: number }
  tier: 'quick' | 'full'
  label: string
  score: number
  max_score: number
  recorded_at?: string
  fact_version?: number
  answers: { qid: string; label: string; option: number }[]
}
export type RiskPolicy = {
  profile: string
  inferred_profile: string
  label: string
  risk_budget: {
    single_stock_weight_max: number
    hhi_max: number
    portfolio_vol_max: number
    beta_max: number
  }
  guardrail: { buy_risk_score_max?: number; sell_risk_score_min?: number }
}
export type Preview = {
  preview_id: string
  fact_version: number
  before: Facts
  after: Facts
  impact: {
    position_risk_impact?: string[]
    gaps?: { detail: string }[]
    entry?: { name?: string }
  }
}
export type EditTarget = {
  kind: 'holding' | 'watchlist' | 'trade' | 'revision' | 'remove'
  position?: Position
  trade?: Trade
  watch?: Watch
  securityName?: string
}
export type Security = {
  code: string
  name: string
  market?: string
  exchange?: string
  entity_id?: string
  kind?: 'stock' | 'fund' | 'index'
  type?: string
  instrument_key?: string | null
  identity_version?: string
  identifiers?: Record<string, unknown>
  attributes?: Record<string, unknown>
  source_evidence?: Record<string, unknown>[]
  expires_at?: number
  usable_for_confirmation?: boolean
}
export const fmt = (value: number | null | undefined) =>
  value == null ? '—' : value.toLocaleString('zh-CN', { maximumFractionDigits: 6 })
export const date = (value: string | null | undefined) => time(value)
export const localTime = (value?: string) => {
  const d = value ? new Date(value) : new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export const quantityUnit = (value?: { ticker?: string; code?: string; quantity_unit?: string }) =>
  value?.quantity_unit ||
  (/^(?:5[01268]\d{4}|159\d{3})$/.test(value?.ticker || value?.code || '') ? '份' : '股')

export const identityLabel = (value: InvestmentIdentity) => {
  if (value.identity_status !== 'verified') return ''
  const kind = value.asset_type === 'fund' ? '基金' : '股票'
  const market = value.exchange === 'SSE' ? '沪市' : value.exchange === 'SZSE' ? '深市' : ''
  return market ? `${kind} · ${market}` : kind
}
