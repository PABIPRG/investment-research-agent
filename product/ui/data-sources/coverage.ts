import {
  markets,
  reasonLabels,
  sameTarget,
  upstreamLabels,
  type Connection,
  type Coverage,
  type DataPlaneState,
} from './model.js'
import { rightLabels } from '../../source-agreements.js'

export function sourceGroups({
  connections,
  upstreams,
}: Pick<DataPlaneState, 'connections' | 'upstreams'>) {
  return (
    upstreams
      .map((row) => ({
        row,
        label: upstreamLabels[row.upstream] ?? row.upstream,
        accounts: connections.filter((c) => c.coverage.some((t) => t.upstream === row.upstream)),
      }))
      // Keep saved blocks reversible after their last service is removed.
      .filter(({ row, accounts }) => !row.enabled || accounts.length)
      .sort((a, b) => b.accounts.length - a.accounts.length)
  )
}

export function sourceWarning(c: Connection, upstreams: DataPlaneState['upstreams']) {
  if (!c.enabled) return
  const off = upstreams
    .filter((row) => !row.enabled && c.coverage.some((t) => t.upstream === row.upstream))
    .map((row) => upstreamLabels[row.upstream] ?? row.upstream)
  if (off.length) return '已屏蔽' + (off.length > 2 ? ' ' + off.length + ' 个来源' : off.join('、'))
  // A personal AKShare alias also follows the direct CNINFO connection.
  if (
    c.adapter_id === 'akshare' &&
    c.coverage.some((t) => t.upstream === 'cninfo' && !t.upstream_enabled)
  )
    return '巨潮资讯连接已停用'
}

// industry_chain.sources.requests_for refreshes one list from both markets.
const universeRights = ['query', 'local', 'batch', 'retain', 'evidence'] as const
const blocked = (label: string, reason = label) => ({ label, reason, local: false, chat: false })

function universeAccess(c: Connection, t: Coverage) {
  const denied = universeRights.find((key) => t.rights[key] === 'deny')
  if (denied) return blocked('已禁止', '已禁止' + rightLabels[denied])
  const pending = universeRights.find((key) => t.rights[key] !== 'allow')
  if (pending) return blocked('待设置', rightLabels[pending] + '待确认')
  const other = t.market === 'CN' ? 'BSE' : 'CN'
  const partner = c.coverage.find(
    (row) => row.market === other && row.capability === t.capability && row.upstream === t.upstream,
  )
  if (!partner?.upstream_enabled || universeRights.some((key) => partner.rights[key] !== 'allow'))
    return blocked('待' + markets[other], '还需核对' + markets[other] + '的使用范围')
  return { label: '允许更新', reason: '已允许两地更新', local: true, chat: false }
}

// These are the saved permissions for a purpose. A probe only describes its
// particular sample and is never evidence of permission to use another feed.
// Keep a short table label and the corresponding reason together. Display
// strings must not decide whether a connection can be used.
function access(c: Connection, t: Coverage) {
  if (!c.configured) return blocked('待配置', '待配置凭据')
  if (!c.enabled) return blocked('已停用')
  if (c.scope_status !== 'active') {
    const label =
      c.scope_status === 'expired'
        ? '已过期'
        : c.scope_status === 'not_started'
          ? '未生效'
          : '待核对'
    return blocked(label, reasonLabels[c.scope_status] ?? '范围待核对')
  }
  if (!t.upstream_enabled) return blocked('已停用', '实际来源已停用')
  // Only a local snapshot asks for a bounded set of fields. Other readers
  // and session requests are rejected for any whitelist, including [].
  const fields = c.scope.fields
  if (
    fields &&
    (t.capability !== 'quote_snapshot' || !fields.includes('price') || !fields.includes('as_of'))
  )
    return blocked('字段受限')
  if (t.capability === 'company_universe') return universeAccess(c, t)
  if (t.rights.query === 'deny') return blocked('已禁止', '已禁止查询')
  if (t.rights.local === 'deny') return blocked('已禁止', '已禁止本地查看')
  if (t.rights.query !== 'allow' || t.rights.local !== 'allow')
    return blocked('待设置', '查询范围待核对')
  if (t.capability === 'security_directory') {
    if (t.rights.directory === 'deny') return blocked('已禁止', '已禁止核对证券身份')
    if (t.rights.directory !== 'allow') return blocked('待设置', '身份核对权限待确认')
    return { label: '允许匹配', reason: '允许本地查询', local: true, chat: false }
  }
  const chat =
    chatRights.every((key) => t.rights[key] === 'allow') &&
    !c.scope.recipients &&
    !c.scope.expires_at &&
    !c.scope.fields
  return { label: chat ? '允许对话' : '仅本地', reason: '允许本地查询', local: true, chat }
}

export const chatRights = ['query', 'local', 'model', 'session', 'evidence'] as const

export function stateFor(c: Connection, t: Coverage) {
  return access(c, t).reason
}

export function applicable(market: string, capability: string) {
  if (capability === 'intraday_ohlcv' || capability === 'sector_membership') return market === 'CN'
  if (capability === 'hk_quote') return market === 'HKEX'
  if (capability === 'issuer_directory') return market !== 'BSE'
  if (capability === 'company_universe') return market !== 'HKEX'
  return true
}

type Row = {
  account: Connection
  target: Coverage
  included: boolean
  permission: ReturnType<typeof access>
  check?: Connection['checks'][number]
}

export function canGrantChat({ account, target, included, permission }: Row) {
  const { scope } = account
  return (
    included &&
    permission.local &&
    !permission.chat &&
    !['company_universe', 'security_directory'].includes(target.capability) &&
    scope.basis !== 'contract' &&
    !scope.fields &&
    !scope.recipients &&
    !scope.expires_at &&
    chatRights.every((key) => target.rights[key] !== 'deny')
  )
}

function summary(rows: Row[], capability: string) {
  const included = rows.filter((r) => r.included)
  if (!included.length) return '需改偏好'
  const allowed = included.filter((r) => r.permission.local)
  if (!allowed.length) {
    const reasons = new Set(included.map((r) => r.permission.label))
    return reasons.size === 1 ? included[0].permission.label : '待处理'
  }
  if (capability === 'company_universe') return '允许更新'
  if (capability === 'security_directory') {
    // Mainland stocks, funds and keyword suggestions are not interchangeable.
    const upstreams = new Set(allowed.map((r) => r.target.upstream))
    if (included.some((r) => !upstreams.has(r.target.upstream))) return '部分可用'
    return '允许匹配'
  }
  return allowed.some((r) => r.permission.chat) ? '允许对话' : '仅本地'
}

export function coverageCell(
  state: Pick<DataPlaneState, 'connections' | 'routes'>,
  market: string,
  capability: string,
) {
  const matches = (t: Pick<Coverage, 'market' | 'capability'>) =>
    t.market === market && t.capability === capability
  const route = state.routes.find(matches)
  const options = state.connections.filter((c) => c.coverage.some(matches))
  // Saved order is relevant even when two accounts use the same upstream.
  if (route && route.mode !== 'auto') {
    const order = (c: Connection) => {
      const i = route.connections.indexOf(c.connection_id)
      return i < 0 ? route.connections.length : i
    }
    options.sort((a, b) => order(a) - order(b))
  }
  const missing = route?.connections.some((id) => !options.some((c) => c.connection_id === id))
  const rows: Row[] = options.flatMap((account) =>
    account.coverage.filter(matches).map((target) => ({
      account,
      target,
      included: route?.mode !== 'only' || route.connections.includes(account.connection_id),
      permission: access(account, target),
      check: account.checks.find((check) => sameTarget(target, check)),
    })),
  )
  // Clearing an old restriction remains possible even if only one account
  // remains. An already reset auto route has no further action to offer.
  const showRouting = options.length > 1 || (!!route && (route.mode !== 'auto' || !!missing))
  const label = !rows.length && !missing ? '未接入' : summary(rows, capability)
  return { label, rows, options, route, missing, showRouting }
}

export type CoverageCell = ReturnType<typeof coverageCell>
