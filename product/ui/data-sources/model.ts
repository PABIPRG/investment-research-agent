import { productFetch } from '../transport.js'

export type ConfigFieldSpec = {
  key: string
  label: string
  field_type: string
  required: boolean
  secret: boolean
  placeholder: string
  description: string
  default: unknown
  options: string[]
  max_length: number
}

export type ProviderHealth = {
  status: string
  consecutive_failures: number
  circuit_open_until: number
  last_error_code: string | null
  last_error_message: string | null
  last_checked_at: string | null
}

export type ProviderView = {
  provider_id: string
  provider_kind: string
  display_name: string
  tier: string
  tier_label: string
  enabled: boolean
  priority: number
  endpoint_url: string | null
  capabilities: string[]
  asset_classes: string[]
  adjustments: string[]
  supports_volume_verified: boolean
  requires_config: boolean
  configured: boolean
  config_schema: ConfigFieldSpec[]
  public_config: {
    configured: boolean
    secret_saved: Record<string, boolean>
    [key: string]: unknown
  }
  health: ProviderHealth
  revision: number
  description: string
  custom_spec?: Record<string, unknown>
}

export type CacheStats = {
  total_bars: number
  symbols: number
  breakdown: {
    symbol: string
    asset_class: string
    adjustment: string
    bars: number
    earliest_date: string
    latest_date: string
  }[]
}

export type DataPlaneState = {
  providers: ProviderView[]
  cache_stats: CacheStats | null
  supported_kinds: string[]
}

export type ConnectionTestResult = {
  status: string
  provider_id?: string
  latency_ms?: number
  message?: string
  error_code?: string | null
}

export const tierLabels: Record<string, string> = {
  L0: '官方原始',
  L1: '公开免费',
  L2: '用户自带凭证 (BYOK)',
  L3: '机构预留',
}

export const capabilityLabels: Record<string, string> = {
  daily_ohlcv: '日线行情',
  quote_snapshot: '实时快照',
  financial_summary: '财务摘要',
  announcements: '公司公告',
  company_profile: '公司资料',
  trading_calendar: '交易日历',
  index_daily: '指数日线',
  news: '市场快讯',
}

export const assetClassLabels: Record<string, string> = {
  a_share: 'A 股',
  etf: '场内 ETF',
  index: '指数',
}
export const adjustmentLabels: Record<string, string> = {
  none: '不复权',
  qfq: '前复权',
  hfq: '后复权',
}

export const healthLabels: Record<string, string> = {
  unknown: '未检测',
  healthy: '正常',
  unhealthy: '异常',
  degraded: '降级',
  circuit_open: '已熔断',
  unconfigured: '未配置',
}

export const scopeNote = '当前版本仅覆盖沪深 A 股与 A 股场内 ETF（含 A 股宽基指数日线）。'

export const tierNote =
  'L0 官方原始披露 · L1 公开免费接口 · L2 用户自带凭证（BYOK，个人自用自负合规责任）· L3 机构授权预留。'

export class DataPlaneError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
  }
}

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await productFetch(`api/huohuo/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  const data = (await response.json().catch(() => undefined)) as
    | { detail?: string; error?: string }
    | undefined
  if (!response.ok)
    throw new DataPlaneError(
      data?.detail || data?.error || '暂时无法完成，请重试。',
      response.status,
    )
  return data as T
}

export function fetchDataPlane(): Promise<DataPlaneState> {
  return call<DataPlaneState>('data-plane')
}

export type DataPlaneCommandOperation =
  | 'preferences'
  | 'config'
  | 'test_connection'
  | 'register_custom'
  | 'delete_custom'
  | 'cache_invalidate'

export function runDataPlaneCommand(
  operation: DataPlaneCommandOperation,
  payload: Record<string, unknown>,
): Promise<any> {
  return call('data-plane-command', { operation, ...payload })
}
