export type StrategyPosition = {
  strategy_id: string
  symbol: string
  name: string
  status: 'holding' | 'flat'
  quantity: number
  avg_cost: number | null
  last_price: number | null
  market_value: number
  cash: number
  equity: number
  signal_intent: number
  updated_day: string
}
export type StrategySignal = {
  id: string
  strategy_id: string
  strategy_revision: number
  symbol: string
  name: string
  side: 'buy' | 'sell'
  signal_date: string
  trade_date: string
  price: number
  quantity: number
  before_quantity: number
  after_quantity: number
  realized_pnl: number | null
  notification_state: string
  notifications: { channel: string; status: string; detail: string }[]
  created_at: number
}
export const heldPositionCount = (positions?: Pick<StrategyPosition, 'status'>[]) =>
  positions?.filter((position) => position.status === 'holding').length ?? 0
export type StrategyShadowState = {
  date: string
  nav: number | null
  history?: { date: string; nav: number }[]
  asset_pool?: {
    top_n: number
    rebalance_days: number
    ranking_days: number
    weighting: string
    selected?: string[]
    latest_rebalance?: {
      date: string
      signal_date: string
      selected: string[]
      ranking: { symbol: string; score_pct: number }[]
    } | null
  } | null
}
export type AdoptedRoute = {
  name: string
  upstream: string
  capability: string
  adjustment: string
}
export type SimulationHistory = {
  trajectory_id: string
  number: number
  track_from: string | null
  through: string | null
  reason: string
  history: { date: string; nav: number }[]
  sources: AdoptedRoute[]
}
