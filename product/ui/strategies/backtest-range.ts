import { MAX_BACKTEST_YEARS } from '../../strategy-limits.js'
import type { Strategy } from './model.js'

export function earliestBacktestStart(end: string, strategy?: Strategy) {
  const period = strategy?.rule?.timeframe
  if (!end || period === '1m') return
  // Both the sidecar and this shortcut use the end-date anniversary, including leap days.
  const date = new Date(end)
  date.setUTCFullYear(date.getUTCFullYear() - MAX_BACKTEST_YEARS)
  if (end.endsWith('-02-29')) date.setUTCDate(0)
  const yearLimit = date.toISOString().slice(0, 10)
  const sourceLimit = period && period !== '1d' ? '2020-01-02' : ''
  return [yearLimit, sourceLimit, strategy?.universe?.valid_from ?? ''].sort().at(-1)
}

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
