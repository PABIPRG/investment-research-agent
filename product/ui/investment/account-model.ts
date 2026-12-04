import { text, type UiText } from '../i18n/runtime.js'
import { money } from '../business-model.js'
export type AccountMetric = {
  value: number | null
  status: 'ok' | 'stale' | 'unavailable'
  reason: string
  currency: 'CNY'
}
export type AccountView = {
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
  sources: { code: string; source: string; as_of: string; stale: boolean }[]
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
