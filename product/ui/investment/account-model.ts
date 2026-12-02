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
function friendlyReason(reason: string): string {
  if (!reason) return ''
  if (reason.includes('手工校正') && reason.includes('昨收基准'))
    return '今日调过持仓，明日恢复日盈亏'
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
export function accountNote(account?: AccountView, error = '') {
  if (error) return error
  if (!account) return '正在加载账户…'
  const notes: string[] = []
  if (account.holdings_status === 'not_recorded') notes.push('还没有记录持仓')
  if (account.coverage && account.coverage.status !== 'complete')
    notes.push(
      `场内报价覆盖 ${account.coverage.covered_count}/${account.coverage.requested_count}，账户总值${account.coverage.status === 'partial' ? '不完整' : '未知'}`,
    )
  if (account.market_value.status === 'stale') notes.push('市值为旧行情参考')
  if (account.market_value.value == null) notes.push(friendlyReason(account.market_value.reason))
  if (account.holding_cost.value == null) notes.push('部分持仓未填成本')
  if (account.daily_pnl.value == null) notes.push(friendlyReason(account.daily_pnl.reason))
  else if (account.daily_pnl.status === 'stale') notes.push('日盈亏为旧行情参考')
  const clean = notes.filter(Boolean)
  if (!clean.length) clean.push(account.holdings_count ? '按已记录持仓与最新行情估算' : '持仓为空')
  return clean.join(' · ')
}
