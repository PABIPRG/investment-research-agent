import { securityName } from '../business-model.js'
import {
  searchMessage,
  selectableSecurities,
  selectionRestriction,
  type SearchResult,
} from '../investment/search-model.js'
import type { InvestmentIdentity, Security } from '../investment/types.js'

export type BasketScope = '固定篮子' | '动态资产池' | '组合条件'

export type PortfolioQuickItem = InvestmentIdentity & {
  ticker: string
  label: string
}

export function isNonStockItem(item: Pick<PortfolioQuickItem, 'ticker' | 'asset_type'>): boolean {
  if (item.asset_type === 'fund' || item.asset_type === 'index') return true
  if (item.asset_type === 'stock') return false
  return /^(?:5[01268]\d{4}|159\d{3}|16\d{4})$/.test(item.ticker)
}

export function resolveQuickCandidate(
  item: PortfolioQuickItem,
  result: SearchResult,
  scope: BasketScope,
): { security?: Security; error?: string } {
  const candidates = selectableSecurities(result).filter((row) => row.code === item.ticker)
  const compatible = candidates.filter(
    (row) =>
      (!item.instrument_key || row.instrument_key === item.instrument_key) &&
      (!item.entity_id || row.entity_id === item.entity_id),
  )
  const chosen = compatible.length === 1 ? compatible[0] : undefined
  if (!chosen) {
    return { error: searchMessage(result) || `未核实 ${item.label}（${item.ticker}）的证券身份` }
  }
  const restriction = selectionRestriction(chosen, 'strategy')
  if (restriction) return { error: restriction }
  if (scope !== '固定篮子' && chosen.kind && chosen.kind !== 'stock') {
    return { error: `${item.label}（${item.ticker}）不能加入${scope}，请选择沪深 A 股。` }
  }
  if (chosen.kind === 'index' || (chosen.kind === 'fund' && !chosen.instrument_key)) {
    return { error: `${item.label}（${item.ticker}）暂不支持加入策略篮子。` }
  }
  return { security: chosen }
}

export function filterQuickItems(
  items: readonly PortfolioQuickItem[],
  keyword: string,
): PortfolioQuickItem[] {
  const q = keyword.trim().toLowerCase()
  if (!q) return [...items]
  return items.filter(
    (item) => item.ticker.toLowerCase().includes(q) || item.label.toLowerCase().includes(q),
  )
}

export function toQuickItems<
  T extends InvestmentIdentity & { ticker: string; name?: string; display_name?: string | null },
>(rows: readonly T[]): PortfolioQuickItem[] {
  const seen = new Set<string>()
  const out: PortfolioQuickItem[] = []
  for (const row of rows) {
    if (!row.ticker || seen.has(row.ticker)) continue
    seen.add(row.ticker)
    const resolved = securityName(row.ticker, row.display_name, row.name)
    out.push({
      ticker: row.ticker,
      label: resolved === '名称待补充' ? row.ticker : resolved,
      entity_id: row.entity_id,
      instrument_key: row.instrument_key,
      identity_version: row.identity_version,
      identity_status: row.identity_status,
      asset_type: row.asset_type,
      exchange: row.exchange,
      currency: row.currency,
    })
  }
  return out
}
