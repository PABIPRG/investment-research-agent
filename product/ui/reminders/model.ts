export interface Reminder {
  id: string
  kind: 'test' | 'mandate' | 'attention' | 'strategy' | 'evolution'
  title: string
  body: string
  created_at: number
  mandate_id?: string
  decision_id?: string
  attention_id?: string
  execution_id?: string
  session_id?: string
  interaction_id?: string
  strategy_id?: string
  signal_id?: string
  preview_token?: string
  persistent?: boolean
  emphasis?: {
    level: 'risk' | 'opportunity' | 'clue'
    reason: 'stop_loss' | 'take_profit' | 'low_buy' | 't_watch' | 'price_condition'
    value: number
    line: number
    source_at: number
    expires_at: number
    focus: boolean
  }
}
export function interactionMatches(row: Reminder, sessionId: string, callId: string) {
  return row.kind === 'attention' && row.session_id === sessionId && row.interaction_id === callId
}
export interface Feed {
  scope: string
  items: Reminder[]
}
export interface ReminderState {
  scope: string
  seen: string[]
  pending: Reminder[]
}
export function ingest(
  state: ReminderState,
  feed: Feed,
  bootstrap = false,
  restored: string[] = [],
): ReminderState {
  const same = state.scope === feed.scope
  const seen = new Set(same ? state.seen : [])
  const currentIds = new Set(feed.items.map((r) => r.id))
  const pending = same
    ? state.pending
        .filter((r) => !r.persistent || currentIds.has(r.id))
        .map((r) => (r.persistent ? feed.items.find((next) => next.id === r.id)! : r))
    : []
  for (const row of feed.items) {
    if (
      !row.id ||
      !['test', 'mandate', 'attention', 'strategy', 'evolution'].includes(row.kind) ||
      !Number.isFinite(row.created_at)
    )
      continue
    if (!seen.has(row.id) && (row.persistent || !bootstrap || restored.includes(row.id)))
      pending.push(row)
    seen.add(row.id)
  }
  return { scope: feed.scope, seen: [...seen].slice(-1000), pending }
}
export function acknowledge(state: ReminderState, id: string): ReminderState {
  return { ...state, pending: state.pending.filter((row) => row.id !== id) }
}
