/** 数据源聊天双入口：只读脱敏视图 + 原生确认的受控管理；不接收或输出密钥。 */
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { businessApi, businessTool, confirmBusiness, cancelled, type Ask } from './business-tools.js'

export const dataSourceToolNames = ['read_data_sources', 'manage_data_sources']

const RESULT_FIELDS = ['status', 'provider_id', 'latency_ms', 'message', 'error_code']

/** sidecar 视图已脱敏；工具层仍只取白名单字段，防止任何意外透传。 */
function publicProvider(provider: any) {
  return {
    provider_id: provider?.provider_id,
    display_name: provider?.display_name,
    tier: provider?.tier,
    tier_label: provider?.tier_label,
    provider_kind: provider?.provider_kind,
    enabled: provider?.enabled,
    priority: provider?.priority,
    configured: provider?.configured,
    secret_saved: provider?.public_config?.secret_saved ?? {},
    capabilities: provider?.capabilities ?? [],
    health: provider?.health ?? null,
    description: provider?.description ?? '',
  }
}

function publicCacheStats(stats: any) {
  if (!stats || typeof stats !== 'object') return null
  return {
    total_bars: stats.total_bars ?? 0,
    symbols: stats.symbols ?? 0,
    breakdown: Array.isArray(stats.breakdown) ? stats.breakdown : [],
  }
}

function publicResult(result: any) {
  if (!result || typeof result !== 'object') return result
  const safe: Record<string, unknown> = {}
  for (const key of RESULT_FIELDS) if (key in result) safe[key] = result[key]
  return safe
}

export function createDataSourceTools(address: string, token: string, ask?: Ask): ToolDefinition[] {
  const api = businessApi(address, token)
  const readProviders = async (exec: ToolRunContext) => {
    const data = await api('/data-plane/providers', exec)
    const providers: Record<string, any>[] = Array.isArray(data.providers) ? data.providers : []
    return {
      providers: providers.map((item) => publicProvider(item)),
      cache_stats: publicCacheStats(data.cache_stats),
      supported_kinds: Array.isArray(data.supported_kinds) ? data.supported_kinds : [],
    }
  }
  return [
    businessTool(
      'read_data_sources',
      '脱敏读取数据源分层、优先级、启用状态、健康与本地日线缓存。不接收或输出密钥；如需填写 API Token 等凭据，请引导用户前往「设置 → 资料源」安全表单。仅覆盖沪深 A 股与 A 股场内 ETF。',
      {},
      [],
      async (_args, exec) => ({ ok: true, data: await readProviders(exec) }),
    ),
    businessTool(
      'manage_data_sources',
      '原生确认后管理数据源：切换启用状态、调整优先级、清除已保存凭据、清理本地日线缓存或测试连通性。本工具不接收或输出任何密钥；如需填写 API Token 等凭据，请引导用户前往「设置 → 资料源」安全表单。仅覆盖沪深 A 股与 A 股场内 ETF。',
      {
        action: { type: 'string', enum: ['update_preferences', 'test_connection', 'clear_config', 'invalidate_cache'] },
        provider_id: { type: 'string', minLength: 1, maxLength: 100 },
        enabled: { type: 'boolean' },
        priority: { type: 'integer', minimum: 1, maximum: 1000 },
        symbol: { type: 'string', minLength: 1, maxLength: 20 },
        asset_class: { type: 'string', enum: ['a_share', 'etf', 'index'] },
        adjustment: { type: 'string', enum: ['none', 'qfq', 'hfq'] },
      },
      ['action'],
      async (args: any, exec: ToolRunContext) => {
        const providerId = () => {
          if (typeof args.provider_id !== 'string' || !args.provider_id.trim())
            throw new Error('该操作需要 provider_id，请先读取数据源核对')
          return args.provider_id as string
        }
        if (args.action === 'test_connection') {
          const data = await api('/data-plane/test-connection', exec, { provider_id: providerId() })
          return { ok: true, data: { result: publicResult(data.result), provider: publicProvider(data.provider) } }
        }
        if (args.action === 'update_preferences') {
          const provider_id = providerId()
          if (args.enabled === undefined && args.priority === undefined)
            throw new Error('请至少提供 enabled 或 priority 之一')
          const current = (await readProviders(exec)).providers.find((p) => p.provider_id === provider_id)
          if (!current) throw new Error('数据源不存在，请先读取数据源核对')
          const update: Record<string, unknown> = { provider_id }
          const changes: string[] = []
          if (args.enabled !== undefined) {
            update.enabled = args.enabled
            changes.push(`状态 ${current.enabled ? '启用' : '停用'} → ${args.enabled ? '启用' : '停用'}`)
          }
          if (args.priority !== undefined) {
            update.priority = args.priority
            changes.push(`优先级 ${current.priority} → ${args.priority}`)
          }
          if (!await confirmBusiness(ask, exec, `${current.display_name}：${changes.join('；')}。数据源路由与优先级即时生效；停用不影响在途请求。`))
            return cancelled
          const data = await api('/data-plane/preferences', exec, { updates: [update] })
          return { ok: true, data: { providers: (Array.isArray(data.providers) ? data.providers : []).map(publicProvider) } }
        }
        if (args.action === 'clear_config') {
          const provider_id = providerId()
          const current = (await readProviders(exec)).providers.find((p) => p.provider_id === provider_id)
          if (!current) throw new Error('数据源不存在，请先读取数据源核对')
          if (!await confirmBusiness(ask, exec, `清除「${current.display_name}」已保存的凭据？不可恢复，清除后该数据源自动停用；需要重新填写才能恢复，请前往「设置 → 资料源」安全表单。`))
            return cancelled
          const data = await api('/data-plane/config', exec, { provider_id, patch: { clear: true } })
          return { ok: true, data: { provider: publicProvider(data.provider) } }
        }
        // invalidate_cache
        if (typeof args.symbol !== 'string' || !args.symbol.trim())
          throw new Error('清理缓存需要明确的 symbol')
        const payload: Record<string, unknown> = { symbol: args.symbol }
        if (args.asset_class !== undefined) payload.asset_class = args.asset_class
        if (args.adjustment !== undefined) payload.adjustment = args.adjustment
        if (!await confirmBusiness(ask, exec, `清理 ${args.symbol} 的本地日线缓存？清理后下次查询将重新向数据源获取；其它标的不受影响。`))
          return cancelled
        return { ok: true, data: await api('/data-plane/cache/invalidate', exec, payload) }
      },
      true,
    ),
  ]
}