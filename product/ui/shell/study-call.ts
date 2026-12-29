export interface Study {
  motion: 'finance' | 'filings' | 'comparison'
  callId: string
  turn: number
  detail?: number
}

const validId = (id: unknown) =>
  typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 200
const quantity = (n: unknown, max: number) =>
  typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= max ? n : undefined

/** DSH's started call is sealed. Ignore prose, partial arguments and ambiguous dispatches. */
export function activeStudy(calls: readonly unknown[]): Study | undefined {
  const started = calls.filter(
    (c): c is Record<string, unknown> =>
      !!c && typeof c === 'object' && 'phase' in c && c.phase === 'start',
  )
  if (started.length !== 1) return
  const { callId, name, turn, argsRaw } = started[0]
  if (
    typeof callId !== 'string' ||
    !validId(callId) ||
    typeof turn !== 'number' ||
    !Number.isSafeInteger(turn) ||
    turn < 1 ||
    typeof argsRaw !== 'string' ||
    argsRaw.length > 8192
  )
    return
  let args
  try {
    args = JSON.parse(argsRaw)
  } catch {
    return
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return
  if (name === 'research_batch') {
    const ids = args.confirmation_ids,
      queries = args.queries
    if (
      Array.isArray(ids) &&
      ids.length >= 2 &&
      ids.length <= 10 &&
      ids.every(validId) &&
      new Set(ids).size === ids.length &&
      Array.isArray(queries) &&
      queries.length >= 1 &&
      queries.length <= 3 &&
      new Set(queries).size === queries.length &&
      queries.every((q) =>
        ['quote_history', 'financials_lookup', 'announcement_search'].includes(q),
      )
    )
      return { callId, turn, motion: 'comparison', detail: ids.length }
    return
  }
  if (!validId(args.confirmation_id)) return
  switch (name) {
    case 'financials_lookup':
      return { callId, turn, motion: 'finance', detail: quantity(args.periods, 20) }
    case 'stock_valuation_lookup':
      return { callId, turn, motion: 'finance' }
    case 'announcement_document_lookup':
    case 'announcement_search':
      return { callId, turn, motion: 'filings', detail: quantity(args.days, 1095) }
    case 'peer_group_builder':
      return { callId, turn, motion: 'comparison' }
  }
}
