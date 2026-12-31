import { strategyFamilyIds } from './strategy-family.js'
import type { StrategyInventoryItem, StrategyWorkflowBand } from './strategy-progress.js'

export function inventoryIdMatch(items: StrategyInventoryItem[], query: string) {
  const id = query.trim().toLowerCase()
  return id ? items.find((item) => item.strategy.id.toLowerCase() === id) : undefined
}

export function searchStrategyInventory(items: StrategyInventoryItem[], query: string) {
  const needle = query.trim().toLocaleLowerCase('zh-CN')
  if (!needle) return { items }
  const focus = inventoryIdMatch(items, needle)
  if (focus) {
    const members = strategyFamilyIds(
      items.map((item) => item.strategy),
      focus.strategy,
    )
    return { items: items.filter((item) => members.has(item.strategy.id)), focus }
  }
  const matches = items.filter((item) => {
    if (needle === '风险警示') return item.riskWarning
    if (['达标', '未达标', '未回测', '回测失败', '样本不足', '回测中'].includes(needle))
      return needle === item.verdict
    const haystack = [
      item.strategy.name,
      item.strategyType,
      item.riskWarning ? '风险警示' : '',
      item.progress.reason,
      ...item.strategy.securities.flatMap((security) => [security.code, security.name]),
    ]
      .join(' ')
      .toLocaleLowerCase('zh-CN')
    return haystack.includes(needle)
  })
  return { items: matches }
}

export function filterStrategyInventory(
  items: StrategyInventoryItem[],
  band: StrategyWorkflowBand | 'all',
  query = '',
) {
  const matches = query ? searchStrategyInventory(items, query).items : items
  return band === 'all' ? matches : matches.filter((item) => item.band === band)
}

const bandRank: Record<StrategyWorkflowBand, number> = {
  pending: 2,
  tracking: 2,
  candidate: 3,
  unknown: 4,
  rejected: 5,
  stopped: 5,
}
const itemRank = (item: StrategyInventoryItem) =>
  item.actionCount > 0 ? 0 : item.riskWarning ? 1 : bandRank[item.band]
export function sortStrategyInventory(items: readonly StrategyInventoryItem[]) {
  return [...items].sort((a, b) => itemRank(a) - itemRank(b))
}
