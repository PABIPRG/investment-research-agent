import { text, type UiText } from '../i18n/runtime.js'
import { money } from '../business-model.js'
import { pct, returnDirection } from '../strategies/strategy-metrics.js'
import { quantityUnit, type Position } from './types.js'
export type AccountMetric = {
  value: number | null
  status: 'ok' | 'stale' | 'unavailable'
  reason: string
  currency: 'CNY'
}
export type AccountView = {
  save_ticket?: { signature: string; payload: string }
  fact_version: number
  observed_at: string
  holdings_status: string
  holdings_count: number
  watchlist_count: number
  coverage?: {
    status: 'complete' | 'partial' | 'unknown'
    requested_count: number
    covered_count: number
    fresh_count: number
    missing_codes: string[]
    stale_codes: string[]
  }
  covered_market_value?: AccountMetric
  market_value: AccountMetric
  holding_cost: AccountMetric
  daily_pnl: AccountMetric
  quote_status?: 'not_requested' | 'ok' | 'empty' | 'error' | 'limit'
  sources: {
    code: string
    source: string
    as_of: string
    quote_as_of?: string
    stale: boolean
    instrument_key?: string | null
    entity_id?: string | null
    identity_version?: string | null
    price?: number
    pct_change?: number | null
  }[]
  position_quotes?: Record<
    string,
    {
      price: number
      change_percent: number | null
      value: number
      weight_percent: number | null
      profit: number | null
      profit_percent: number | null
    }
  >
  missing_codes: string[]
  warnings: string[]
  scope_note: string
}
function friendlyReason(reason: string, t: UiText): string {
  if (!reason) return ''
  if (reason.includes('手工校正') && reason.includes('昨收基准')) return t('account.adjusted')
  return reason
}
export function shortQuoteTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return `${hh}:${mm}`
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`
}
type HoldingQuote = {
  price: string
  change?: string
  direction?: 'rise' | 'fall'
  status: string
  stale?: boolean
}
export function holdingQuote(
  position: Position,
  version: number,
  account: AccountView | undefined,
  error = '',
  t: UiText = text,
): HoldingQuote {
  const unavailable = (status: string) => ({ price: '—', status })
  if (error) return unavailable(t('quote.failed'))
  if (!account) return unavailable(t('quote.loading'))
  if (!Number.isSafeInteger(version) || account.fact_version !== version)
    return unavailable(t('quote.sync'))
  if (account.quote_status === 'error') return unavailable(t('quote.failed'))
  if (account.quote_status === 'limit') return unavailable(t('quote.limit'))
  if (account.quote_status !== 'ok' || !Array.isArray(account.sources))
    return unavailable(t('quote.missing'))
  const matches = account.sources.filter((s) => s?.code === position.ticker)
  if (matches.length !== 1) return unavailable(t('quote.missing'))
  const [source] = matches
  const fund = position.asset_type === 'fund' || quantityUnit(position) === '份'
  // Only legacy stocks without a saved identity may use a code-only quote.
  const keyRequired = fund || !!position.instrument_key || position.identity_status === 'verified'
  const expected = position.instrument_key || `${position.exchange}:${position.ticker}`
  if (
    (source.instrument_key ? source.instrument_key !== expected : keyRequired) ||
    (source.entity_id ?? null) !== (position.entity_id ?? null) ||
    (source.identity_version ?? null) !== (position.identity_version ?? null)
  )
    return unavailable(t('quote.unmatched'))
  const asOf = source.quote_as_of ?? source.as_of
  const time = typeof asOf === 'string' && shortQuoteTime(asOf)
  const price = source.price
  if (
    !time ||
    typeof source.stale !== 'boolean' ||
    price == null ||
    !Number.isFinite(price) ||
    price <= 0
  )
    return unavailable(t('quote.missing'))
  const digits = fund ? 3 : 2
  return {
    price: price.toLocaleString('zh-CN', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }),
    change: Number.isFinite(source.pct_change) ? pct(source.pct_change, true) : t('quote.noClose'),
    direction: returnDirection(source.pct_change),
    status: source.stale ? t('quote.stale', { time }) : time,
    stale: source.stale,
  }
}
export function accountAmount(metric: AccountMetric | undefined, hidden: boolean, error: string) {
  if (error) return '读取失败'
  if (!metric) return '读取中'
  if (metric.value == null || !Number.isFinite(metric.value)) return '—'
  return hidden ? '••••' : money(metric.value)
}
export function accountNote(account?: AccountView, error = '', t: UiText = text) {
  if (error) return error
  if (!account) return t('account.loading')
  const notes: string[] = []
  if (account.holdings_status === 'not_recorded') notes.push(t('account.notRecorded'))
  if (account.coverage && account.coverage.status !== 'complete')
    notes.push(
      t('account.partial', {
        covered: account.coverage.covered_count,
        requested: account.coverage.requested_count,
        status:
          account.coverage.status === 'partial' ? t('account.incomplete') : t('account.unknown'),
      }),
    )
  if (account.market_value.status === 'stale') notes.push(t('account.staleMarket'))
  if (account.market_value.value == null) notes.push(friendlyReason(account.market_value.reason, t))
  if (account.holding_cost.value == null) notes.push(t('account.missingCost'))
  if (account.daily_pnl.value == null) notes.push(friendlyReason(account.daily_pnl.reason, t))
  else if (account.daily_pnl.status === 'stale') notes.push(t('account.stalePnl'))
  const clean = notes.filter(Boolean)
  if (!clean.length)
    clean.push(account.holdings_count ? t('account.estimated') : t('account.noHoldings'))
  return clean.join(' · ')
}
