import { executionListQuery, type ResearchListQuery } from '../research-query.js'
import { productFetch } from './transport.js'
import { ApiError } from './shared/api.js'
export type ResearchConclusion = { title: string; body: string; truncated?: boolean }

export interface ResearchResult {
  review_status?: 'summary_only'
  review_note?: string
  execution_id?: string
  summary?: string
  error?: string
  evidence_ids?: string[]
  judgements?: Record<string, { judgement: string; reason?: string; evidence_refs?: string[] }>
}
/** Browser read models; unknown fields never become generated facts. */
export interface Execution {
  source_status?: 'unavailable' | 'summary_only'
  execution_id: string
  question: string
  status: string
  revision: number
  mandate_revision?: number
  scope: { entity_id: string; exchange: string; operation: string }
  current_attempt: string | null
  created_at: number
  updated_at: number
  result: ResearchResult | null
  research_conclusion?: ResearchConclusion | null
}
export interface ExecutionList {
  executions: Execution[]
  limit: number
  has_more: boolean
  next_cursor: string | null
}
export interface BusinessEvent {
  seq: number
  kind: string
  created_at: number
  data: Record<string, unknown>
}
export interface Evidence {
  evidence_id: string
  attempt_id: string
  status: string
  source: string
  observed_at?: string
  data_as_of?: string | null
  source_url?: string
  reason?: string
  limitations?: string[]
  raw?: { source?: string; complete?: boolean }
  scope?: {
    entity_id?: string
    operation?: string
    period?: string
    metric?: string
    exchange?: string
  }
  values?: {
    items?: Record<string, unknown>[]
    name?: string | null
    price?: string
    previous_close?: string
    change?: string
    change_percent?: string
    currency?: string
    metric?: string
    period?: string
    unit?: string
    records?: Record<string, unknown>[]
    profile?: Record<string, unknown>[]
  }
}
export const states: Record<string, string> = {
  queued: '排队中',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  interrupted: '已中断',
  cancelled: '已取消',
}
export const eventNames: Record<string, string> = {
  'research.requested': '已从对话提交研究',
  'execution.created': '研究请求已接受',
  'attempt.claimed': '开始研究',
  'model.submission_reserved': '已安排模型处理',
  'runtime.accepted': '火火已开始处理问题',
  'execution.succeeded': '结果已校验并保存',
  'execution.failed': '本次研究没有完成',
  'execution.interrupted': '超时未完成，已标记中断',
  'execution.cancel': '你已取消',
  'execution.cancelled': '研究已取消',
  'execution.intraday_deferred': '休市期间等待开盘',
  'execution.quote_superseded': '原报价已过期，后续按新报价核对',
  'execution.retry': '你已要求重试，重新排队',
}
export const internalEvents = new Set(['model.admission'])
export function label(table: Record<string, string>, key: string, fallback: string): string {
  return Object.hasOwn(table, key) ? table[key] : fallback
}
export function time(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  const date = new Date(typeof value === 'number' ? value * 1000 : value)
  return Number.isNaN(date.getTime())
    ? '—'
    : new Intl.DateTimeFormat('zh-CN', {
        ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(date)
}
export function safeSource(value?: string): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(value)
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href
      : undefined
  } catch {
    return undefined
  }
}
export function message(error: unknown): string {
  return error instanceof Error ? error.message : '暂时无法读取，请重试。'
}
/** Request data only from fixed same-origin endpoints; server owns all credentials. */
export async function read<T>(
  kind: 'executions' | 'execution' | 'events' | 'evidence',
  signal: AbortSignal,
  id?: string,
  query: ResearchListQuery = {},
): Promise<T> {
  const response = await productFetch(
    `api/huohuo/${kind}${kind === 'executions' ? executionListQuery(query) : id ? `?${new URLSearchParams({ id })}` : ''}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
    },
  )
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: string } | null
    if (response.status === 502 && error?.error === 'response_too_large')
      throw new ApiError(
        '记录内容超过页面读取上限，请通过本机 CLI 核对完整记录。其他区域仍可查看。',
        response.status,
        'oversized',
      )
    throw new ApiError(
      response.status === 400
        ? '分页位置或筛选条件无效，请切换筛选后重新读取。'
        : response.status === 401
          ? '登录已失效，请重新打开本机应用入口。'
          : response.status === 403
            ? '当前连接无权读取研究记录，请检查本机实例。'
            : response.status === 404
              ? '这项研究不存在或当前实例无法访问。'
              : response.status === 502
                ? '返回的数据暂时无法展示，请重试。'
                : '后台暂时不可用，请确认火火服务仍在运行，然后重试。',
      response.status,
    )
  }
  const data: unknown = await response.json()
  const object = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value)
  const optionalText = (value: unknown) =>
    value === undefined || value === null || typeof value === 'string'
  const texts = (value: unknown) =>
    Array.isArray(value) && value.every((item) => typeof item === 'string')
  const result = (value: unknown) =>
    value === null ||
    (object(value) &&
      optionalText(value.summary) &&
      optionalText(value.error) &&
      (value.evidence_ids === undefined || texts(value.evidence_ids)))
  const execution = (value: unknown) =>
    object(value) &&
    typeof value.execution_id === 'string' &&
    typeof value.question === 'string' &&
    typeof value.status === 'string' &&
    object(value.scope) &&
    typeof value.scope.entity_id === 'string' &&
    typeof value.created_at === 'number' &&
    typeof value.updated_at === 'number' &&
    Number.isFinite(value.created_at) &&
    Number.isFinite(value.updated_at) &&
    typeof value.revision === 'number' &&
    optionalText(value.current_attempt) &&
    result(value.result)
  const valid =
    kind === 'executions'
      ? object(data) &&
        Array.isArray(data.executions) &&
        data.executions.every(execution) &&
        typeof data.has_more === 'boolean' &&
        data.limit === 50 &&
        (data.next_cursor === null ||
          (typeof data.next_cursor === 'string' && /^[0-9a-f-]{36}$/i.test(data.next_cursor))) &&
        data.has_more === Boolean(data.next_cursor)
      : kind === 'execution'
        ? execution(data)
        : Array.isArray(data) &&
          data.every(
            (row) =>
              object(row) &&
              (kind === 'events'
                ? typeof row.seq === 'number' &&
                  typeof row.kind === 'string' &&
                  typeof row.created_at === 'number' &&
                  object(row.data)
                : typeof row.evidence_id === 'string' &&
                  typeof row.attempt_id === 'string' &&
                  typeof row.status === 'string' &&
                  typeof row.source === 'string' &&
                  [row.observed_at, row.data_as_of, row.source_url, row.reason].every(
                    optionalText,
                  ) &&
                  (row.limitations === undefined || texts(row.limitations)) &&
                  (row.values === undefined ||
                    (object(row.values) &&
                      [
                        'name',
                        'price',
                        'previous_close',
                        'change',
                        'change_percent',
                        'currency',
                      ].every((key) =>
                        optionalText(row.values && (row.values as Record<string, unknown>)[key]),
                      )))),
          )
  if (!valid) throw new Error('返回的数据格式无法识别，请重试。')
  return data as T
}
