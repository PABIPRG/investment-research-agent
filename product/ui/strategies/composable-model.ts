import type { DraftNumber } from '../shared/draft-number.js'

export type ComposableDraft = {
  timeframe: string
  match: 'all' | 'any'
  conditions: {
    field: 'volume' | 'close' | 'open' | 'high' | 'low'
    daily?: boolean
    comparison: 'gt' | 'gte' | 'lt' | 'lte'
    lookback: DraftNumber
    percent: DraftNumber
  }[]
  targetEnabled: boolean
  targetPercent: DraftNumber
  floorEnabled: boolean
  floorPercent: DraftNumber
  timeEnabled: boolean
  maxBars: DraftNumber
  commissionBps: DraftNumber
  sellTaxBps: DraftNumber
  slippageBps: DraftNumber
}

export function initialComposition(): ComposableDraft {
  return {
    timeframe: '1d',
    match: 'all',
    conditions: [
      { field: 'volume', comparison: 'gt', lookback: 1, percent: 100 },
      { field: 'close', comparison: 'gte', lookback: 1, percent: 3 },
    ],
    targetEnabled: true,
    targetPercent: 10,
    floorEnabled: true,
    floorPercent: 5,
    timeEnabled: true,
    maxBars: 30,
    commissionBps: 0,
    sellTaxBps: 0,
    slippageBps: 0,
  }
}

function number(value: DraftNumber) {
  if (value === '') throw Error('请填写数值')
  return value
}

const parameter = (defaultValue: number, min: number, max: number, step: number) => ({
  default: defaultValue,
  min,
  max,
  step,
})

export function buildComposableRule(draft: ComposableDraft) {
  const parameters: Record<string, ReturnType<typeof parameter>> = {}
  const params: Record<string, number> = {}
  const args = draft.conditions.map((condition, index) => {
    const name = `signal_${index + 1}`
    params[name] = number(condition.percent) / 100
    parameters[name] = parameter(number(condition.percent) / 100, -1, 10, 0.01)
    return {
      op: condition.comparison,
      left: {
        op: 'change',
        field: condition.field,
        lookback: number(condition.lookback),
        ...(draft.timeframe !== '1d' && condition.daily ? { timeframe: '1d' } : {}),
      },
      right: { op: 'param', name },
    }
  })
  const exits: Record<string, unknown>[] = []
  if (draft.targetEnabled) {
    params.target_return = number(draft.targetPercent) / 100
    parameters.target_return = parameter(number(draft.targetPercent) / 100, 0, 10, 0.01)
    exits.push({
      id: 'target',
      when: {
        op: 'gt',
        left: { op: 'position', field: 'return' },
        right: { op: 'param', name: 'target_return' },
      },
      fill: 'next_open',
    })
  }
  if (draft.floorEnabled) {
    params.exit_floor = number(draft.floorPercent) / 100
    parameters.exit_floor = parameter(number(draft.floorPercent) / 100, -1, 10, 0.01)
    exits.push({
      id: 'floor',
      when: {
        op: 'lt',
        left: { op: 'position', field: 'return' },
        right: { op: 'param', name: 'exit_floor' },
      },
      fill: 'next_open',
    })
  }
  if (draft.timeEnabled) {
    params.max_bars = number(draft.maxBars)
    parameters.max_bars = parameter(number(draft.maxBars), 1, 500, 1)
    exits.push({
      id: 'time',
      when: {
        op: 'gte',
        left: { op: 'position', field: 'bars' },
        right: { op: 'param', name: 'max_bars' },
      },
      fill: 'close',
    })
  }
  return {
    params,
    rule: {
      version: 1,
      timeframe: draft.timeframe,
      parameters,
      signal: { op: draft.match, args },
      exits,
      execution: {
        entry_fill: 'next_open',
        allow_fractional: true,
        commission_bps: number(draft.commissionBps),
        sell_tax_bps: number(draft.sellTaxBps),
        slippage_bps: number(draft.slippageBps),
      },
    },
  }
}
