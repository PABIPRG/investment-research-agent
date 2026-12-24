export type ComposableDraft = {
  timeframe: string
  match: 'all' | 'any'
  conditions: {
    field: 'volume' | 'close' | 'open' | 'high' | 'low'
    comparison: 'gt' | 'gte' | 'lt' | 'lte'
    lookback: number
    percent: number
  }[]
  targetEnabled: boolean
  targetPercent: number
  floorEnabled: boolean
  floorPercent: number
  timeEnabled: boolean
  maxBars: number
  commissionBps: number
  sellTaxBps: number
  slippageBps: number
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
    params[name] = condition.percent / 100
    parameters[name] = parameter(condition.percent / 100, -1, 10, 0.01)
    return {
      op: condition.comparison,
      left: { op: 'change', field: condition.field, lookback: condition.lookback },
      right: { op: 'param', name },
    }
  })
  const exits: Record<string, unknown>[] = []
  if (draft.targetEnabled) {
    params.target_return = draft.targetPercent / 100
    parameters.target_return = parameter(draft.targetPercent / 100, 0, 10, 0.01)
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
    params.exit_floor = draft.floorPercent / 100
    parameters.exit_floor = parameter(draft.floorPercent / 100, -1, 10, 0.01)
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
    params.max_bars = draft.maxBars
    parameters.max_bars = parameter(draft.maxBars, 1, 500, 1)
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
        commission_bps: draft.commissionBps,
        sell_tax_bps: draft.sellTaxBps,
        slippage_bps: draft.slippageBps,
      },
    },
  }
}
