import { lookbackLabel } from './strategy-limits.js'

/** Public contract shared by chat and settings. Authorization lives in the sidecar. */
export const operations = {
  switch: '切换到约定备源',
  detach: '解除备用来源',
  omit: '取消补充资料',
  rebind: '改用其他来源',
  pause: '暂停并解绑',
  end: '结束委托',
  exclude: '移出定期回测',
  retire: '停止跟踪并移出回测',
  delete: '删除策略',
  cancel: '终止本次任务',
  bind: '保存来源约定',
  grant_chat: '确认对话使用范围',
}
export const fallbacks: Record<string, string> = {
  timeout: '请求超时',
  unavailable: '来源故障',
  rate_limited: '请求限流',
  empty: '没有数据',
  incomplete: '资料不完整',
  inactive: '主源停用或授权失效',
}
export const kinds = {
  mandate: '持续委托',
  position: '持仓监控',
  watch: '跟踪提醒',
  strategy: '定期回测',
  once: '在途任务',
}
export type Action = keyof typeof operations
export function actionSummary(items: { action: Action }[]) {
  const counts = new Map<Action, number>()
  for (const { action } of items) counts.set(action, (counts.get(action) ?? 0) + 1)
  return [...counts].map(([key, count]) => operations[key] + ' ' + count + ' 项').join('，')
}
export type Grant = {
  connection_id: string
  name?: string
  market: string
  capability: string
  upstream: string
  rights: Record<string, string>
}
export type RouteRef = { connection_id: string; upstream: string; revision: number }
export type Route = RouteRef & { name: string }
export type Option = Route & { available: boolean; preferred: boolean; reason: string }
export type Binding<R extends RouteRef = RouteRef> = {
  key: string
  primary: R
  backup?: R
  fallback_on?: string[]
}
export type Need = Partial<Binding<Route>> & {
  key: string
  capability: string
  market: string
  asset_class: string
  adjustment: string
  required: boolean
  options: Option[]
}
export const watchDependency =
  '这里选择后续报价来源。低吸参考价仍取自原委托，两处来源和约定都有效时才会检查。'
export type Target = {
  key: string
  id: string
  kind: keyof typeof kinds
  name: string
  version: string
  revision: number
  generation: number
  agreement_version: number
  state: string
  status: 'ready' | 'blocked' | 'waiting_for_binding'
  actions: string[]
  needs: Need[]
  recommendation?: { ready: boolean; bindings: unknown[]; grants: unknown[]; reason: string }
  issue?: { status: string; reason?: string; recover?: string }
  detail: {
    mode?: string
    daily_time?: string
    shadow?: boolean
    forward_only?: boolean
    history_only?: boolean
    can_revalidate?: boolean
    requires_low_quote?: boolean
    through?: string | null
    lookback_days?: number
    subject?: string
    exchange?: string
  }
}
export type Inventory = { targets: Target[] }
export type Affected = Target & {
  references: {
    key: string
    role: 'primary' | 'backup' | 'reference'
    required: boolean
    upstream: string
  }[]
  activity: { jobs: number; notifications: number; collecting: boolean }
  allowed: Action[]
  confirmations: Partial<Record<Action, string>>
  alternative?: { action: Action; bindings: Binding<Route>[] }
  cleanup?: {
    strategy_positions: number
    strategy_signals: number
    shadow_equity: number
    shadows: number
    evolution_previews: number
    strategy_backtests: number
    gene_archive: number
    events_ledger: number
  }
}
export type Impact = {
  connection_id: string
  revision: number
  version: string
  name: string
  enabled: boolean
  removable: boolean
  items: Affected[]
  counts: Partial<Record<Target['kind'] | 'shadow' | 'switch' | 'pause', number>>
  history: { kind: string; total: number }[]
  routes: { market: string; capability: string; mode: string; connections: string[] }[]
  custom: boolean
  shared: number
}
export type Choice = {
  target: string
  version: string
  action: Action
  ack?: string
  bindings?: Binding[]
}
export type PlanID = { operation_id: string; plan_digest: string }
export type Confirmation = PlanID & { signature: string; expires_at: number; request: unknown }
type Approved = Binding<Route> &
  Pick<Need, 'market' | 'capability' | 'asset_class' | 'adjustment' | 'required'>
type Change = {
  target: string
  references?: Affected['references']
  action: Action
  name: string
  bindings: Approved[]
  state: string
  cleanup?: Affected['cleanup']
  kind: Target['kind']
  detail: Target['detail']
}
export type Preview = {
  confirmation: Confirmation
  plan: { name: string } & (
    | {
        operation: 'remove'
        items: Change[]
        routes: Impact['routes']
        custom: boolean
        shared: number
        delete_definition: boolean
      }
    | {
        operation: 'bind'
        revalidate?: boolean
        requires_low_quote?: boolean
        pause_simulation?: Target['detail']
        bindings: Approved[]
        prior: Approved[]
        actions: string[]
        agreement_version: number
        state: string
        target: string
      }
    | {
        operation: 'bind_many'
        items: {
          target: string
          name: string
          bindings: Approved[]
          grants?: Grant[]
          grant_notes?: string[]
          prior: Approved[]
          detail: Target['detail']
          revalidate: boolean
          agreement_version: number
          background?: boolean
          enrolled?: boolean
        }[]
        skipped?: { target: string; name: string; reason: string }[]
      }
    | {
        operation: 'grant_chat'
        connection_id: string
        market: string
        capability: string
        grants: Grant[]
        grant_notes: string[]
        model_forwarding: boolean
      }
  )
}
export type Receipt = PlanID & {
  status: 'committed' | 'not_committed'
  operation: 'bind' | 'bind_many' | 'grant_chat' | 'remove'
  failed?: { target: string; name: string; reason: string }[]
  skipped?: { target: string; name: string; reason: string }[]
  removed?: boolean
  items: {
    target: string
    name: string
    action: Action
    agreement_version?: number
    revalidation?: string
    deleted?: unknown
  }[]
}

export function routeRef(route: RouteRef): RouteRef {
  return { connection_id: route.connection_id, upstream: route.upstream, revision: route.revision }
}
export function decide(item: Affected, action: Action, bindings?: Binding[]): Choice {
  const ack = item.confirmations[action]
  return {
    target: item.key,
    version: item.version,
    action,
    ...(ack ? { ack } : {}),
    ...(bindings ? { bindings } : {}),
  }
}
export function removal(impact: Impact, choices: Choice[], deleteDefinition = false) {
  return {
    operation: 'remove',
    connection_id: impact.connection_id,
    expected_revision: impact.revision,
    impact_version: impact.version,
    choices,
    delete_definition: deleteDefinition,
  }
}
export function effects(item: Pick<Affected, 'cleanup'>) {
  const c = item.cleanup
  if (!c) return ''
  return (
    '将清理 ' +
    c.strategy_positions +
    ' 个模拟持仓、' +
    c.strategy_signals +
    ' 条信号、' +
    c.shadow_equity +
    ' 天模拟历史、' +
    c.strategy_backtests +
    ' 项关联回测和 ' +
    (c.evolution_previews + c.gene_archive + c.events_ledger) +
    ' 项演进及事件记录。保留删除前审计快照，真实持仓和交易不变。'
  )
}

export const rightLabels = {
  test: '连接检测',
  verify: '样本核验',
  query: '查询',
  local: '本地查看',
  compute: '本地计算',
  directory: '核对证券身份',
  model: '发送给模型',
  session: '进入对话历史',
  evidence: '保存必要依据',
  batch: '批量查询',
  scheduled: '后台定时访问',
  backtest: '本地回测',
  retain: '保存明细',
  derived: '保存计算结果',
  report: '导出分析结论',
  raw_export: '导出明细',
  notify: '发送通知',
}

export const capabilityLabels: Record<string, string> = {
  daily_ohlcv: '日线行情',
  intraday_ohlcv: '分钟行情',
  sector_membership: '板块成分',
  quote_snapshot: '实时快照',
  financial_summary: '财务摘要',
  announcements: '公司公告',
  company_profile: '公司资料',
  trading_calendar: '交易日历',
  index_daily: '指数日线',
  news: '市场快讯',
  market_scan: '市场排行',
  security_directory: '证券名录',
  issuer_directory: '发行人对照',
  company_universe: '产业链基础清单',
  research_table: '专题资料',
  hk_quote: '港币柜台历史行情',
}

export const markets: Record<string, string> = { CN: '沪深', BSE: '北交所', HKEX: '港股' }
export const upstreamLabels: Record<string, string> = {
  sina: '新浪',
  eastmoney: '东方财富',
  cninfo: '巨潮资讯',
  cls: '财联社',
  tencent: '腾讯',
  tushare: 'Tushare',
  mainland: '沪深交易所',
  baostock: 'BaoStock',
  hkex: '港交所',
  bse: '北交所',
  cnindex: '国证指数',
  ths: '同花顺',
  csindex: '中证指数',
  legu: '乐咕乐股',
  chinabond: '中国债券信息网',
  baidu: '百度股市通',
  cctv: '央视网',
}

type SourceVersion = { upstream: string; revision: number }

/** Settings and confirmed chat requests use the same source versions and one receipt. */
export function forUpstream(selection: SourceVersion | SourceVersion[], enabled: boolean) {
  const rows = Array.isArray(selection) ? selection : [selection]
  if (!rows.length || (enabled && rows.length > 1))
    throw Error('请选择要屏蔽的来源，解除时请逐项操作。')
  const upstreams = rows.map(({ upstream, revision }) => ({
    upstream,
    expected_revision: revision,
  }))
  return { action: 'upstream', enabled, ...(upstreams.length === 1 ? upstreams[0] : { upstreams }) }
}

export function grantSummary(grants: Grant[] = []) {
  return grants
    .map((g) => {
      const rights = Object.keys(g.rights)
        .map((k) => rightLabels[k as keyof typeof rightLabels] ?? k)
        .join('、')
      return (
        (g.name || g.connection_id) +
        ' · ' +
        (markets[g.market] ?? g.market) +
        ' · ' +
        (capabilityLabels[g.capability] ?? g.capability) +
        ' · ' +
        (upstreamLabels[g.upstream] ?? g.upstream) +
        '：允许' +
        rights +
        '。这项授权会持续保存在该连接上，其他任务使用同一来源时也按此范围检查。'
      )
    })
    .join(' ')
}

export const consequence: Partial<Record<Action, string>> = {
  end: '结束后不再跟进，已有记录保留。',
  retire: '停止策略跟踪并移出定期回测。保留已有回测、模拟记录和真实持仓。',
  exclude: '保留策略和历史记录。若是最后一条，空计划会停止。',
  pause: '保留条件与历史。重新选源并确认后，才能恢复。',
  cancel: '撤销本次任务，未返回的结果会被丢弃。',
}

/** The replacement consent never starts a new simulated portfolio. */
export function strategyBindingNotice(detail: Target['detail']) {
  if (detail.shadow) return simulationChange(detail)
  if (detail.forward_only) return '这份名单只能正向跟踪。保存来源后，请确认模拟起点。'
  if (detail.history_only) return '只在名单有效期内使用这里确认的来源回测，不能开启当前跟踪。'
  return '手动和定期回测都使用这里确认的来源。模拟起点需另行确认。'
}

export function simulationChange(detail: Target['detail']) {
  const through = detail.through ? '（截至 ' + detail.through + '）' : ''
  if (detail.forward_only) {
    return '暂停模拟，单独保留旧记录' + through + '。切换来源后请重新确认模拟起点，收益分开计算。'
  }
  const window = detail.lookback_days ? '近 ' + lookbackLabel(detail.lookback_days) : '原定区间'
  return (
    '暂停模拟，单独保留旧记录' +
    through +
    '。按新来源复核' +
    window +
    '，完成后还要确认新起点，收益分开计算。'
  )
}
