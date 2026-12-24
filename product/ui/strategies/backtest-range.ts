import type { Strategy } from './model.js'

// Use the market date even when the browser is in a different time zone.
export function backtestRange(strategy?: Strategy, now = Date.now()) {
  const day = 86400000
  const yesterday = new Date(now + 8 * 3600000 - day).toISOString().slice(0, 10)
  const { valid_from: from, valid_to: to } = strategy?.universe ?? {}
  const max = to && to < yesterday ? to : yesterday
  const intraday = strategy?.rule?.timeframe && strategy.rule.timeframe !== '1d'
  const start = new Date(Date.parse(max) - (intraday ? 42 : 729) * day).toISOString().slice(0, 10)
  return { start: from && from > start ? from : start, end: max, max }
}
