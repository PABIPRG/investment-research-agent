/** Settings and chat share the same read model and revisioned mutation path. */
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  businessApi,
  businessTool,
  confirmBusiness,
  cancelled,
  requestKey,
  type Ask,
} from './business-tools.js'

import { readAgreement, changeAgreement } from './source-agreement-tools.js'
import { agreementFields, agreementQuery } from './source-agreement-view.js'
import { forUpstream, upstreamLabels } from '../source-agreements.js'

export const dataSourceToolNames = ['read_data_sources', 'manage_data_sources']
const id = {
  type: 'string',
  minLength: 1,
  maxLength: 128,
  pattern: '^[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$',
}
const market = { type: 'string', enum: ['CN', 'BSE', 'HKEX'] }
const list = (v: any): any[] => (Array.isArray(v) ? v : [])
const pick = (v: any, keys: string[]) =>
  Object.fromEntries(
    keys.flatMap((k) =>
      ['string', 'boolean', 'number'].includes(typeof v?.[k]) ? [[k, v[k]]] : [],
    ),
  )
const target = ['market', 'capability', 'upstream']
const labels: Record<string, string> = {
  CN: '沪深',
  BSE: '北交所',
  HKEX: '港股',
  security_directory: '证券名录',
  issuer_directory: '发行人对照',
  daily_ohlcv: '日线行情',
  intraday_ohlcv: '分钟行情',
  sector_membership: '板块成分',
  index_daily: '指数日线',
  financial_summary: '财务摘要',
  announcements: '公司公告',
  company_profile: '公司资料',
  quote_snapshot: '行情快照',
  trading_calendar: '交易日历',
  market_scan: '市场排行',
  news: '快讯',
  research_table: '专题资料',
  hk_quote: '港币柜台历史行情',
}
const location = (row: any) =>
  target
    .map((k) => labels[row[k]] ?? row[k])
    .filter(Boolean)
    .join(' · ')
const actions = [
  'test',
  'verify',
  'query',
  'local',
  'compute',
  'directory',
  'scheduled',
  'batch',
  'backtest',
  'evidence',
  'retain',
  'derived',
  'model',
  'session',
  'report',
  'raw_export',
  'notify',
]

// Never forward endpoints, provider payloads, detailed errors, credentials or a user-supplied spec.
function publicProvider(c: any, filter: any) {
  const saved = c.public_config?.secret_saved ?? {}
  const coverage = list(c.coverage)
    .filter((t) => target.every((k) => !filter[k] || t[k] === filter[k]))
    .map((t) => {
      const check = list(c.checks).find((row) => target.every((k) => t[k] === row[k]))
      return {
        ...pick(t, [...target, 'upstream_enabled', 'test_state']),
        rights: pick(t.rights, actions),
        check: check ? pick(check, ['status', 'checked_at']) : null,
      }
    })
  return {
    ...pick(c, [
      'provider_id',
      'connection_id',
      'display_name',
      'adapter_id',
      'tier',
      'tier_label',
      'provider_kind',
      'enabled',
      'priority',
      'configured',
      'revision',
      'scope_status',
      'removable',
    ]),
    secret_saved: Object.fromEntries(
      Object.entries(saved).filter(([, v]) => typeof v === 'boolean'),
    ),
    capabilities: list(c.capabilities).filter((v) => typeof v === 'string'),
    health: pick(c.health, ['status', 'last_checked_at']),
    coverage,
    limits: pick(c.scope, ['expires_at', 'starts_at', 'max_days']),
    dependencies: list(c.dependencies).map((x) => pick(x, ['market', 'capability', 'mode'])),
  }
}

function safeView(data: any, filter: any = {}) {
  const providers = list(data.connections ?? data.providers).map((c) => publicProvider(c, filter))
  return {
    providers: providers.filter((c) => !target.some((k) => filter[k]) || c.coverage.length),
    routes: list(data.routes).map((r) => ({
      ...pick(r, ['market', 'capability', 'mode']),
      connections: list(r.connections).filter((id) => typeof id === 'string'),
    })),
    upstreams: list(data.upstreams).map((u) => pick(u, ['upstream', 'enabled'])),
    pending: pick(data.pending, ['status', 'mandates']),
    cache_stats: data.cache_stats
      ? { ...pick(data.cache_stats, ['total_bars', 'symbols']), breakdown: [] }
      : null,
    guidance: '检测只验证样本。凭据和使用范围请在设置 → 资料源中填写。旧日线缓存仅供清理。',
  }
}

export function createDataSourceTools(address: string, token: string, ask?: Ask): ToolDefinition[] {
  const api = businessApi(address, token)
  const read = (exec: ToolRunContext) => api('/data-plane/providers', exec)
  return [
    businessTool(
      'read_data_sources',
      '按市场、资料类型和实际来源查看连接、允许用途、检测状态、取数偏好和待绑定委托。view=agreements 查看任务约定和可选来源，impact 配合 provider_id 查看移除影响，result 用操作编号及方案摘要核对回执。view=revision 按 provider_id、market、symbol、trade_date、field 追查行情更正影响，可指定原资料 source_version 和 page。只读本地记录。',
      { market, capability: id, upstream: id, ...agreementQuery },
      [],
      async (args, exec) => ({
        ok: true,
        data: (await readAgreement(api, exec, args)) ?? safeView(await read(exec), args),
      }),
    ),
    businessTool(
      'manage_data_sources',
      '原生确认后新增停用的连接、调整状态和优先级、检测指定样本、设置取数偏好、屏蔽来源、清除凭据。action=upstream 时，屏蔽多个来源用 upstreams 和 enabled=false，单项屏蔽或解除用 upstream 和 enabled。bind 按任务选择主备和切换条件，remove 提交完整 choices 处理依赖并移除。grant_chat 通过 provider_id、market、capability 和 upstream 指定单个实际来源，核对对话所需的查询、本地查看、发送给模型、进入对话历史和保存必要依据；不会打开留存、后台或通知。结束、停止跟踪、删除需逐项确认。填写凭据仍须前往设置 → 资料源。',
      {
        action: {
          type: 'string',
          enum: [
            'add',
            'update_preferences',
            'test_connection',
            'clear_config',
            'invalidate_cache',
            'upstream',
            'route',
            'bind',
            'remove',
            'grant_chat',
          ],
        },
        ...agreementFields,
        provider_id: id,
        market,
        capability: id,
        upstream: id,
        upstreams: { type: 'array', minItems: 2, maxItems: 32, items: id, uniqueItems: true },
        name: { type: 'string', minLength: 1, maxLength: 60 },
        enabled: { type: 'boolean' },
        priority: { type: 'integer', minimum: 1, maximum: 1000 },
        mode: { type: 'string', enum: ['auto', 'only', 'prefer'] },
        connections: { type: 'array', maxItems: 32, items: id, uniqueItems: true },
        symbol: { type: 'string', minLength: 1, maxLength: 20 },
        asset_class: { type: 'string', enum: ['a_share', 'etf', 'index'] },
        adjustment: { type: 'string', enum: ['none', 'qfq', 'hfq'] },
      },
      ['action'],
      async (a: any, exec) => {
        const fields: Record<string, string[]> = {
          add: ['provider_id', 'name'],
          update_preferences: ['provider_id', 'enabled', 'priority'],
          test_connection: ['provider_id', ...target],
          clear_config: ['provider_id'],
          bind: ['target', 'bindings'],
          grant_chat: ['provider_id', 'market', 'capability', 'upstream'],
          remove: ['provider_id', 'choices', 'delete_definition'],
          invalidate_cache: ['symbol', 'asset_class', 'adjustment'],
          upstream: ['upstream', 'upstreams', 'enabled'],
          route: ['market', 'capability', 'mode', 'connections'],
        }
        if (Object.keys(a).some((k) => k !== 'action' && !fields[a.action].includes(k)))
          throw Error('本次操作包含不相关的参数')
        if (['bind', 'remove', 'grant_chat'].includes(a.action))
          return changeAgreement(api, exec, a, ask)
        if (a.action === 'invalidate_cache') {
          if (!a.symbol?.trim()) throw Error('请指定需要清理的证券代码')
          if (
            !(await confirmBusiness(
              ask,
              exec,
              '清理 ' + a.symbol + ' 的旧版本地日线记录？新查询不会复用这些记录。',
            ))
          )
            return cancelled
          const { action: _, ...payload } = a
          const result = await api('/data-plane/cache/invalidate', exec, payload)
          return { ok: true, data: { deleted: result.deleted } }
        }
        const view = await read(exec)
        const accounts = list(view.connections)
        const find = (key: string) => accounts.find((c) => c.connection_id === key)
        let command: Record<string, unknown>
        let question: string
        if (a.action === 'upstream') {
          if (a.enabled === undefined || (a.upstreams ? a.upstream || a.enabled : !a.upstream))
            throw Error('请明确要屏蔽的来源，解除屏蔽时请逐项操作')
          const keys: string[] = a.upstreams ?? [a.upstream]
          const sources = keys.map((key) => {
            const source = list(view.upstreams).find((u) => u.upstream === key)
            if (!source || typeof source.enabled !== 'boolean' || source.enabled === a.enabled)
              throw Error('来源不存在或状态已变化，请重新核对')
            return source
          })
          const names = keys.map((key) => upstreamLabels[key] ?? key).join('、')
          const services = accounts.filter((c) =>
            list(c.coverage).some((t) => keys.includes(t.upstream)),
          )
          question = (a.enabled ? '解除对' + names + '的屏蔽' : '屏蔽' + names) + '？'
          if (services.length)
            question +=
              '会影响 ' +
              services.length +
              ' 项服务，包括' +
              services.map((c) => '「' + c.display_name + '」').join('、') +
              '。'
          question += a.enabled
            ? '各服务开关保持原状。'
            : '所有服务都将停止从所选来源取数，尚未返回的结果也会丢弃。'
          command = forUpstream(sources, a.enabled)
        } else if (a.action === 'route') {
          if (
            !a.market ||
            !a.capability ||
            !a.mode ||
            !a.connections ||
            (a.mode === 'auto') !== !a.connections.length
          )
            throw Error('请核对市场、资料类型、偏好与连接顺序')
          const names = a.connections.map((key: string) => {
            const c = find(key)
            if (
              !c?.coverage.some((t: any) => t.market === a.market && t.capability === a.capability)
            )
              throw Error('该连接未接入指定资料')
            return c.display_name
          })
          const mode =
            a.mode === 'only' ? '只使用' : a.mode === 'prefer' ? '优先使用' : '自动按优先级'
          question = location(a) + ' 改为' + mode + names.join('、') + '？下一次查询生效。'
          const route = list(view.routes).find(
            (r) => r.market === a.market && r.capability === a.capability,
          )
          command = { ...a, expected_revision: route?.revision ?? 0 }
        } else {
          const c = find(a.provider_id)
          if (!c) throw Error('请先读取资料源，核对连接编号')
          command = {
            action: 'update',
            connection_id: c.connection_id,
            expected_revision: c.revision,
          }
          if (a.action === 'add') {
            if (
              !a.name?.trim() ||
              c.provider_kind !== 'builtin' ||
              c.connection_id !== c.adapter_id ||
              c.adapter_id === 'directory'
            )
              throw Error('请选择可新增账户的内置数据源并填写名称')
            question =
              '为 ' +
              c.display_name +
              ' 新增连接「' +
              a.name +
              '」？默认停用，凭据和范围请在设置中填写。'
            command = { action: 'add', adapter_id: c.adapter_id, name: a.name }
          } else if (a.action === 'test_connection') {
            const t = list(c.coverage).find(
              (t) => target.every((k) => !a[k] || a[k] === t[k]) && t.test_state === 'allow',
            )
            if (!c.enabled || !c.configured || !t)
              throw Error('当前无法检测，请核对启用状态、市场和使用范围')
            question =
              '检测「' +
              c.display_name +
              '」的 ' +
              location(t) +
              '？本次样本为 ' +
              t.sample +
              '，仅访问所选来源，可能分页并消耗额度。'
            command = { ...command, action: 'verify', ...pick(t, [...target, 'sample_id']) }
          } else if (a.action === 'clear_config') {
            if (!c.config_schema?.some((s: any) => s.secret)) throw Error('此连接没有可清除的凭据')
            question =
              '清除「' + c.display_name + '」的凭据？此操作不可恢复，连接将停用并重置使用范围。'
            command.config = { clear: true }
          } else {
            const changes = []
            if (a.enabled !== undefined) {
              command.enabled = a.enabled
              changes.push((c.enabled ? '启用' : '停用') + ' → ' + (a.enabled ? '启用' : '停用'))
            }
            if (a.priority !== undefined) {
              command.priority = a.priority
              changes.push('优先级 ' + c.priority + ' → ' + a.priority)
            }
            if (!changes.length) throw Error('请明确启用状态或优先级')
            question =
              '调整「' +
              c.display_name +
              '」的设置？' +
              changes.join('，') +
              '。停用会丢弃在途结果。'
          }
        }
        if (!(await confirmBusiness(ask, exec, question))) return cancelled
        const data = await api('/data-plane/connections', exec, {
          ...command,
          request_id: requestKey(exec, 'manage_data_sources'),
        })
        return {
          ok: true,
          data: {
            result: pick(data.result, [
              'status',
              'count',
              'reason',
              'connection_id',
              'revision',
              'action',
              ...target,
            ]),
            ...safeView(data, pick(a, target)),
          },
        }
      },
      true,
    ),
  ]
}
