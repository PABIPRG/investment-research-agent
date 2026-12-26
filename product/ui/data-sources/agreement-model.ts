import {
  DataPlaneError,
  type Connection,
  type Coverage,
  runDataPlaneCommand,
  markets,
  capabilityLabels,
  upstreamLabels,
} from './model.js'
import {
  fallbacks,
  routeRef,
  type Affected,
  type Choice,
  type Impact,
  type Route,
  type Target,
  type Need,
  type Binding,
  type RouteRef,
  type Action,
  type PlanID,
  type Receipt,
  type Inventory,
  type Preview,
  type Confirmation,
} from '../../source-agreements.js'

export function request<T>(action: string, values: Record<string, unknown> = {}): Promise<T> {
  return runDataPlaneCommand('agreement', { command: { action, ...values } })
}
export function recommendedItems(rows: Target[], keys: string[]) {
  const byKey = new Map(rows.map((row) => [row.key, row]))
  const items = []
  for (const key of keys) {
    const row = byKey.get(key)
    // The saved version survives plan changes and unbinding. Only the server
    // knows whether that agreement still covers the current strategy.
    if (
      !row ||
      row.kind !== 'strategy' ||
      row.state !== 'tracking' ||
      row.detail.history_only ||
      row.status !== 'waiting_for_binding' ||
      row.issue?.recover !== 'bind' ||
      !row.recommendation?.ready
    )
      return
    items.push({ target: key, version: row.version })
  }
  return items.length ? items : undefined
}

export type ChatGrant = { account: Connection; coverage: Coverage }
export async function sourcePreview(chat?: ChatGrant, recommend?: string[]) {
  if (chat) {
    const { market, capability, upstream } = chat.coverage
    return request<Preview>('preview', {
      operation: 'grant_chat',
      connection_id: chat.account.connection_id,
      market,
      capability,
      upstream,
    })
  }
  const { targets } = await request<Inventory>('inventory')
  const items = recommendedItems(targets, recommend ?? [])
  if (!items) throw new DataPlaneError('策略或资料源状态已变化，请返回策略列表刷新后再核对。', 409)
  return request<Preview>('preview', { operation: 'bind_many', items })
}

export function receiptNotice(r: Receipt) {
  if (r.removed) return '已移除连接和本机凭据'
  if (r.operation === 'grant_chat') return '已确认对话使用范围'
  return r.failed?.length ? '部分来源约定已保存' : '已保存来源约定'
}

export function verifyReceipt(r: Receipt, id: PlanID) {
  if (
    r?.status !== 'committed' ||
    r.operation_id !== id.operation_id ||
    r.plan_digest !== id.plan_digest ||
    !Array.isArray(r.items)
  )
    throw Error('回执不完整，请按原编号查询结果。')
}
export function readReceipt({ operation_id, plan_digest }: PlanID) {
  return request<Receipt>('result', { operation_id, plan_digest })
}
export async function submitAgreement(confirmation: Confirmation) {
  remember(confirmation)
  try {
    const result = await request<Receipt>('commit', { confirmation })
    verifyReceipt(result, confirmation)
    return result
  } catch (err) {
    if (err instanceof DataPlaneError && [400, 401, 403, 404, 409, 413, 422].includes(err.status)) {
      remember()
      throw err
    }
    // A timeout or malformed response does not tell us whether the server committed.
    return undefined
  }
}
export type Selections = Record<string, Choice>
export type Draft = Record<string, Partial<Binding>>
export const routeName = (r: Route) => r.name + ' · ' + (upstreamLabels[r.upstream] ?? r.upstream)
export function purpose(n: Pick<Need, 'market' | 'capability'> & Partial<Need>) {
  return [
    markets[n.market],
    capabilityLabels[n.capability] ?? n.capability,
    n.asset_class === 'index' ? '指数' : n.asset_class === 'etf' ? 'ETF' : '',
    n.adjustment === 'qfq' ? '前复权' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}
export const reasonText = (reasons: string[] = []) =>
  reasons.map((k) => fallbacks[k] ?? k).join('、')
export const optionId = (r?: RouteRef) => (r ? r.connection_id + '/' + r.upstream : '')
export const options = (n: Need, omit?: string) => n.options.filter((o) => o.connection_id !== omit)
export const eligible = (n: Need, ref?: RouteRef, omit?: string) =>
  options(n, omit).find(
    (o) => o.available && optionId(o) === optionId(ref) && o.revision === ref?.revision,
  )

export function initial(target: Target, omit?: string, chosen?: Binding[]) {
  const draft: Draft = {}
  for (const n of target.needs) {
    const prior: Partial<Binding> = chosen ? (chosen.find((b) => b.key === n.key) ?? {}) : n
    const find = (r?: RouteRef) =>
      options(n, omit).find((o) => o.available && optionId(o) === optionId(r))
    const primary =
      find(prior.primary) ??
      (!prior.primary && n.required
        ? options(n, omit).find((o) => o.available && o.preferred)
        : undefined)
    const backup = find(prior.backup)
    draft[n.key] = {
      key: n.key,
      primary: primary && routeRef(primary),
      backup: backup && routeRef(backup),
      fallback_on: backup ? prior.fallback_on : [],
    }
  }
  return draft
}
export function selected(target: Target, draft: Draft, omit?: string): Binding[] | undefined {
  const rows: Binding[] = []
  for (const n of target.needs) {
    const row = draft[n.key]
    if (!row?.primary && !n.required && !row?.backup) continue
    if (!eligible(n, row?.primary, omit) || !row?.primary) return
    const choice: Binding = { key: n.key, primary: routeRef(row.primary) }
    if (row.backup) {
      if (
        !eligible(n, row.backup, omit) ||
        row.backup.connection_id === row.primary.connection_id ||
        !row.fallback_on?.length
      )
        return
      choice.backup = routeRef(row.backup)
      choice.fallback_on = row.fallback_on
    }
    rows.push(choice)
  }
  return rows.length ? rows : undefined
}
export function retain(impact: Impact, prior: Selections) {
  const next: Selections = {}
  for (const item of impact.items) {
    const old = prior[item.key]
    if (!old || old.ack || item.version !== old.version || !item.allowed.includes(old.action))
      continue
    if (
      old.bindings &&
      !selected(item, Object.fromEntries(old.bindings.map((b) => [b.key, b])), impact.connection_id)
    )
      continue
    next[item.key] = old
  }
  return next
}
export function changes(
  old: Impact | undefined,
  fresh: Impact,
  before: Selections,
  kept: Selections,
  restored = false,
) {
  if (!old && restored)
    return (
      '已重新核对并保留 ' + Object.keys(kept).length + ' 项选择。结束、停止跟踪和删除需重新确认。'
    )
  if (!old || old.connection_id !== fresh.connection_id) return ''
  const prior = new Map(old.items.map((i) => [i.key, i]))
  const now = new Set(fresh.items.map((i) => i.key))
  const describe = (label: string, rows: Affected[]) =>
    rows.length ? label + rows.map((i) => i.name).join('、') : ''
  return (
    [
      old.revision !== fresh.revision ? '连接或使用范围有变化' : '',
      describe(
        '新增依赖：',
        fresh.items.filter((i) => !prior.has(i.key)),
      ),
      describe(
        '已无依赖：',
        old.items.filter((i) => !now.has(i.key)),
      ),
      describe(
        '状态已更新：',
        fresh.items.filter((i) => prior.has(i.key) && prior.get(i.key)?.version !== i.version),
      ),
      '已保留 ' + Object.keys(kept).length + ' 项有效选择',
      describe(
        '请重新确认：',
        fresh.items.filter((i) => before[i.key] && !kept[i.key]),
      ),
    ]
      .filter(Boolean)
      .join('。') + '。'
  )
}
export function candidates(items: Affected[], choices: Selections, action: Action) {
  return items.filter(
    (row) =>
      !choices[row.key] &&
      row.allowed.includes(action) &&
      ((action === 'switch' && row.kind === 'mandate') || action === 'pause'),
  )
}
const storageKey = 'huohuo.pending-source-operation'
export function remember(id?: PlanID) {
  try {
    if (id)
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({ operation_id: id.operation_id, plan_digest: id.plan_digest }),
      )
    else sessionStorage.removeItem(storageKey)
  } catch {
    /* An open panel can still query its own result. */
  }
}
export function pending(): PlanID | undefined {
  try {
    const value = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
    if (typeof value?.operation_id === 'string' && typeof value.plan_digest === 'string')
      return { operation_id: value.operation_id, plan_digest: value.plan_digest }
  } catch {
    /* Storage is optional. */
  }
}
