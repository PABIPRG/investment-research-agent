import type { DraftNumber } from '../shared/draft-number.js'
import { pointDirections } from '../../index-alert.js'

export const metrics: Record<string, [string, string]> = {
  price: ['股价', ' 元'],
  pct_change: ['涨跌幅', '%'],
  change_percent: ['涨跌幅', '%'],
  change: ['涨跌额', ' 元'],
  volume_ratio: ['量比', ''],
  turnover: ['换手率', '%'],
  amount_yi: ['成交额', ' 亿元'],
  rsi_14: ['RSI(14)', ''],
  macd_hist: ['MACD 柱', ''],
}
export const operators: Record<string, string> = {
  ...pointDirections,
  '==': '等于',
  '!=': '不等于',
}

export type RuleCondition<N extends DraftNumber = number> =
  | { type: 'semantic'; claim: string; expected?: 'met' | 'unmet'; min_confidence?: number }
  | { type: 'numeric'; metric: string; operator: string; threshold: N }
  | { type: 'all' | 'any'; conditions: RuleCondition<N>[] }

export type ContactRule<N extends DraftNumber = number> = {
  mode: 'condition' | 'scheduled_delivery' | 'periodic_check' | 'due_reminder'
  condition?: RuleCondition<N>
  time?: string
  trading_days_only?: boolean
  notify_on?: string
  cooldown_minutes?: N
}
export const semanticCondition: RuleCondition = { type: 'semantic', claim: 'notable_change' }

// 与侧车 compile_condition 的资料范围一致。旧快照中的涨跌幅与量价接口字段不同。
export function operationMetrics(operation: string): string[] {
  switch (operation) {
    case 'quote_snapshot':
      return ['price', 'change', 'change_percent']
    case 'market_quote':
      return ['price', 'pct_change', 'volume_ratio', 'turnover', 'amount_yi']
    case 'market_technical':
      return ['rsi_14', 'macd_hist']
    default:
      return []
  }
}

/** 切换资料只改变可选项。原条件留在草稿中，直到用户明确替换或切回原范围。 */
export function canSaveCondition(
  condition: RuleCondition<DraftNumber> | undefined,
  operation: string,
): boolean {
  if (!condition || condition.type === 'semantic') return true
  if (condition.type === 'numeric')
    return (
      operationMetrics(operation).includes(condition.metric) && Number.isFinite(condition.threshold)
    )
  return condition.conditions.every((child) => canSaveCondition(child, operation))
}
