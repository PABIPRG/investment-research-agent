import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { createHash } from 'node:crypto'
import { businessApi, cancelled, confirmBusiness, type Ask } from './business-tools.js'
import {
  capabilityLabels,
  markets,
  upstreamLabels,
  consequence,
  operations,
  actionSummary,
  simulationChange,
  watchDependency,
  effects,
  fallbacks,
  rightLabels,
  grantSummary,
  decide,
  removal,
  type Binding,
  type Impact,
  type Inventory,
  type Preview,
  type Action,
  type PlanID,
  type Route,
  type Need,
} from '../source-agreements.js'
import { inventoryView, impactView, receiptView } from './source-agreement-view.js'
import { revisionResult } from '../source-revisions.js'

type Api = ReturnType<typeof businessApi>
type Picked = { target: string; action: Action; bindings?: Binding[] }
function channel(api: Api, exec: ToolRunContext) {
  const session_id =
    'chat-source:' + createHash('sha256').update(exec.agent!.session.id).digest('hex')
  return (action: string, values: Record<string, unknown> = {}) =>
    api('/data-plane/agreements', exec, {
      action,
      ...values,
      ...(['inventory', 'impact', 'revision_chat'].includes(action) ? {} : { session_id }),
    })
}
type Send = ReturnType<typeof channel>
function allowed(args: Record<string, unknown>, fields: string[]) {
  if (Object.keys(args).some((k) => !fields.includes(k))) throw Error('本次查询包含不相关的参数')
}

export async function readAgreement(api: Api, exec: ToolRunContext, args: any) {
  const send = channel(api, exec)
  if (args.view === 'revision') {
    allowed(args, [
      'view',
      'provider_id',
      'market',
      'symbol',
      'trade_date',
      'field',
      'source_version',
      'page',
    ])
    const { provider_id, view, ...criteria } = args
    if (!provider_id || !args.market || !args.symbol || !args.trade_date || !args.field)
      throw Error('请指定连接、市场、证券代码、交易日和更正字段')
    return revisionResult(
      await send('revision_chat', { connection_id: provider_id, ...criteria }),
      args.page ?? 1,
    )
  }
  if (args.view === 'agreements') {
    allowed(args, ['view'])
    return inventoryView(await send('inventory'))
  }
  if (args.view === 'impact') {
    allowed(args, ['view', 'provider_id'])
    if (!args.provider_id) throw Error('请先指定要核对的连接')
    return impactView(await send('impact', { connection_id: args.provider_id }))
  }
  if (args.view === 'result') {
    allowed(args, ['view', 'operation_id', 'plan_digest'])
    if (!args.operation_id || !args.plan_digest) throw Error('请提供同一会话中的操作编号和方案摘要')
    return receiptView(
      await send('result', { operation_id: args.operation_id, plan_digest: args.plan_digest }),
    )
  }
  allowed(args, ['view', 'market', 'capability', 'upstream'])
}

const name = (s: string) => s.replace(/[\r\n\t\u2028\u2029]+/g, ' ')
const route = (r: Route) =>
  name(r.name) + '（' + (upstreamLabels[r.upstream] ?? r.upstream) + '，' + r.connection_id + '）'
const purpose = (b: Pick<Need, 'market' | 'capability'>) =>
  [markets[b.market] ?? b.market, capabilityLabels[b.capability] ?? b.capability].join(' ')
function sources(rows: (Binding<Route> & Omit<Need, 'options'>)[]) {
  return rows
    .map(
      (b) =>
        purpose(b) +
        (b.asset_class === 'index' ? ' 指数' : b.asset_class === 'etf' ? ' ETF' : '') +
        (b.adjustment === 'qfq' ? ' 前复权' : '') +
        (b.required ? '（必需）' : '（补充）') +
        '用 ' +
        route(b.primary) +
        (b.backup
          ? '，仅在 ' +
            b.fallback_on?.map((k) => fallbacks[k]).join('、') +
            ' 时用 ' +
            route(b.backup)
          : ''),
    )
    .join('\n')
}
function summary({ plan: p }: Preview) {
  if (p.operation === 'grant_chat')
    return [
      '确认允许「' + name(p.name) + '」用于对话？',
      (markets[p.market] ?? p.market) + ' · ' + (capabilityLabels[p.capability] ?? p.capability),
      '对话需要把查询结果发送给模型并写入对话历史。不会因此打开留存、后台定时或通知。',
      grantSummary(p.grants),
    ].join('\n')
  if (p.operation === 'bind_many')
    return [
      '确认保存 ' + p.items.length + ' 条策略的推荐资料源？',
      ...p.items.map(
        (item) =>
          name(item.name) +
          '\n' +
          (item.prior?.length ? '原约定\n' + sources(item.prior) + '\n新约定\n' : '') +
          sources(item.bindings) +
          (item.detail?.shadow ? '\n' + simulationChange(item.detail) : '') +
          (item.revalidate ? '\n将重新安排这条策略的回测。' : '') +
          (item.grants?.length ? '\n' + grantSummary(item.grants) : '') +
          (item.background === false ? '\n后台验证目前关闭，确认来源后也不会自动跟踪。' : '') +
          (item.enrolled === false ? '\n这条策略尚未加入后台计划。' : ''),
      ),
      ...(p.skipped?.length
        ? [
            '这次不能确认：' +
              p.skipped.map((s) => name(s.name) + '（' + s.reason + '）').join('；'),
          ]
        : []),
    ].join('\n')
  if (p.operation === 'bind')
    return [
      '确认保存「' + name(p.name) + '」第 ' + p.agreement_version + ' 版来源约定？',
      p.pause_simulation && simulationChange(p.pause_simulation),
      p.requires_low_quote && watchDependency,
      p.prior.length ? '原约定\n' + sources(p.prior) : '',
      '新约定\n' + sources(p.bindings),
      ...(p.revalidate ? ['生效中的计划将重新安排这条策略的回测。'] : []),
      '用途包括 ' +
        p.actions.map((k) => rightLabels[k as keyof typeof rightLabels] ?? k).join('、') +
        '。',
      p.state === 'paused'
        ? '保存后仍保持暂停。'
        : p.requires_low_quote
          ? '更换后续报价来源后，先前执行和待发提醒将失效。'
          : '先前执行将失效，后续只按这里确认的来源取数。',
    ]
      .filter(Boolean)
      .join('\n')
  return [
    '确认移除「' + name(p.name) + '」并清除本机凭据？以下 ' + p.items.length + ' 项会一起处理。',
    actionSummary(p.items),
    ...p.items.map(
      (i) =>
        name(i.name) +
        ' · ' +
        operations[i.action] +
        (i.references?.some((r) => r.role === 'reference')
          ? '（结束使用该低吸参考价的本次做T观察）'
          : '') +
        (i.detail?.shadow ? '（含模拟跟踪）' : '') +
        (i.bindings.length ? '\n' + sources(i.bindings) : '') +
        (i.kind === 'strategy' && i.bindings.length && i.detail?.can_revalidate !== false
          ? '。生效中的计划会重新安排回测。'
          : '') +
        (i.cleanup ? '\n' + effects(i) : ''),
    ),
    p.routes.length ? '一起解除取数偏好 ' + p.routes.map(purpose).join('、') + '。' : '',
    p.custom ? (p.delete_definition ? '同时删除接口定义。' : '保留接口定义和其他账户。') : '',
    '迟到结果会被丢弃，已交给渠道的消息可能仍在途中。受限明细和下载将不可用。',
  ]
    .filter(Boolean)
    .join('\n')
}
async function prepareRemoval(send: Send, args: any) {
  if (!args.provider_id) throw Error('请先指定要移除的连接')
  const impact: Impact = await send('impact', { connection_id: args.provider_id })
  if (!impact.removable) throw Error('内置连接可以停用，不能移除')
  if (args.delete_definition && (!impact.custom || impact.shared))
    throw Error('不能删除内置或仍在使用的接口定义')
  const picks: Picked[] = args.choices ?? []
  const pending = new Map(impact.items.map((i) => [i.key, i]))
  const choices = picks.map((p) => {
    const item = pending.get(p.target)
    if (!item || !item.allowed.includes(p.action) || !!p.bindings !== (p.action === 'rebind'))
      throw Error('请按当前清单逐项选择，只有改约时可指定新来源')
    pending.delete(p.target)
    return decide(item, p.action, p.bindings)
  })
  if (pending.size)
    throw Error('还有 ' + pending.size + ' 项未选择处理方式。请先读取该连接的影响清单。')
  return removal(impact, choices, args.delete_definition)
}
async function prepareBinding(send: Send, args: any) {
  if (!args.target || !args.bindings) throw Error('请先选择任务和每项必需资料的来源')
  const current: Inventory = await send('inventory')
  const t = current.targets.find((t) => t.key === args.target)
  if (!t) throw Error('请重新查看可绑定的委托和策略')
  return { operation: 'bind', target: t.key, version: t.version, bindings: args.bindings }
}
function prepareChatGrant(args: any) {
  if (!args.provider_id || !args.market || !args.capability)
    throw Error('请指定连接、市场和资料类型')
  return {
    operation: 'grant_chat',
    connection_id: args.provider_id,
    market: args.market,
    capability: args.capability,
    ...(args.upstream ? { upstream: args.upstream } : {}),
  }
}

export async function changeAgreement(api: Api, exec: ToolRunContext, args: any, ask?: Ask) {
  const send = channel(api, exec)
  const body =
    args.action === 'grant_chat'
      ? prepareChatGrant(args)
      : args.action === 'bind'
        ? await prepareBinding(send, args)
        : await prepareRemoval(send, args)
  const preview: Preview = await send('preview', body)
  const items =
    preview.plan.operation === 'remove'
      ? preview.plan.items
          .filter(
            (i) =>
              ['end', 'retire', 'delete'].includes(i.action) ||
              (i.action === 'rebind' && i.detail?.shadow),
          )
          .map(
            (i) =>
              '单独确认' +
              operations[i.action] +
              '「' +
              name(i.name) +
              '」？' +
              (i.detail?.shadow ? '这条策略正在模拟跟踪。' : '') +
              (i.action === 'delete'
                ? effects(i)
                : i.action === 'rebind'
                  ? simulationChange(i.detail)
                  : consequence[i.action]) +
              '任一项取消，整次移除都不会保存。',
          )
      : []
  if (!(await confirmBusiness(ask, exec, summary(preview), items))) return cancelled
  const { confirmation } = preview
  const id: PlanID = {
    operation_id: confirmation.operation_id,
    plan_digest: confirmation.plan_digest,
  }
  try {
    const committed = await send('commit', { confirmation })
    if (committed.status === 'committed') return { ok: true, data: receiptView(committed) }
  } catch (err: any) {
    if (err.http_status >= 400 && err.http_status < 500) throw err
  }
  // Read by the original operation key. A timeout is never an instruction to submit again.
  const result = await send('result', id).catch(() => undefined)
  if (result?.status === 'committed') return { ok: true, data: receiptView(result) }
  return {
    ok: false,
    error: 'submission_unknown',
    ...id,
    detail: '结果待核实，请用 read_data_sources 的 result 查询原操作，勿重复提交。',
  }
}
