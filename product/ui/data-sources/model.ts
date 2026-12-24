import { markets, upstreamLabels } from '../../source-agreements.js'
export { markets, upstreamLabels }
export { forUpstream } from '../../source-agreements.js'
import { capabilityLabels } from '../../source-agreements.js'
export { capabilityLabels }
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
  connections: Connection[]
  routes: Route[]
  upstreams: { upstream: string; revision: number; enabled: boolean }[]
  pending: { mandates: number; status: string; reason: string }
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
  | 'agreement'
  | 'connection'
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

export const reasonLabels: Record<string, string> = {
  restored: '业务库已恢复，请核对凭据和使用范围后再启用',
  allow: '可检测',
  unknown: '范围待确认',
  deny: '范围受限',
  disabled: '已停用',
  unconfigured: '待配置',
  stale: '需重新检测',
  control: '待核对',
  upstream_disabled: '实际来源已停用',
  verified: '样本已验证',
  unavailable: '检测失败',
  rate_limited: '额度不足',
  timeout: '请求超时',
  invalid: '口径未通过核对',
  incomplete: '资料不完整',
  circuit_open: '连续失败，暂缓请求',
  empty: '样本无记录',
  no_sample: '暂无检测样本',
  expired: '已过期',
  not_started: '尚未生效',
  unsupported: '未接入',
  range_exceeded: '超出允许区间',
  error: '配置待核对',
  recipient: '接收方受限',
  fields: '字段受限',
}
export type Right = 'allow' | 'deny' | 'unknown'
export type Rights = Record<string, Right>
export type Target = { market: string; capability: string; upstream: string }
export type Coverage = Target & {
  rights: Rights
  sample: string
  sample_id: string
  upstream_enabled: boolean
  test_state: string
}
export type Route = Pick<Target, 'market' | 'capability'> & {
  revision: number
  mode: 'auto' | 'prefer' | 'only'
  connections: string[]
}
export type Rule = Omit<Target, 'upstream'> & { upstream?: string; rights: Rights }
export type Scope = {
  rights?: Rights
  rules?: Rule[]
  expires_at?: number
  starts_at?: number
  max_days?: number
  basis?: string
  recipients?: string[]
  fields?: string[]
}
export type Connection = ProviderView & {
  connection_id: string
  adapter_id: string
  scope: Scope
  scope_status: string
  rights: Rights
  removable: boolean
  dependencies: Route[]
  coverage: Coverage[]
  scope_revision: number
  credential_revision: number
  checks: (Target & {
    status: string
    checked_at: string
    details: { sample: string; count?: number; reason?: string }
  })[]
  history: (Target & {
    status: string
    reason: string
    created_at: string
    quality?: { expected: number; accepted: number; rejected: number; reason: string }
  })[]
}
export function sameTarget(a: Target, b: Target) {
  return a.market === b.market && a.capability === b.capability && a.upstream === b.upstream
}
export function targetLabel(item: Target) {
  return [
    markets[item.market],
    capabilityLabels[item.capability],
    upstreamLabels[item.upstream] ?? item.upstream,
  ].join(' · ')
}
export function connectionCommand(command: Record<string, unknown>) {
  return runDataPlaneCommand('connection', {
    command: { ...command, request_id: command.request_id ?? crypto.randomUUID() },
  })
}
export function forConnection(c: Connection, patch: Record<string, unknown>) {
  return {
    action: 'update',
    connection_id: c.connection_id,
    expected_revision: c.revision,
    ...patch,
  }
}
