import { request } from '../shared/api.js'
import type { ActivityExecution, MandateView } from '../mandates/model.js'

type ActivityPage = { executions: ActivityExecution[]; next_cursor: string | null }
export type ActivitySnapshot = {
  items: MandateView[]
  next_cursor?: string | null
  pages: Record<string, ActivityPage>
  expanded: boolean
}
async function page(id: string, signal: AbortSignal, after?: string | null) {
  const params = new URLSearchParams({ id, section: 'activity' })
  if (after) params.set('after', after)
  const data = await request<ActivityPage>('mandate-history?' + params, undefined, signal)
  if (
    !Array.isArray(data.executions) ||
    data.executions.length > 5 ||
    !(data.next_cursor === null || typeof data.next_cursor === 'string')
  )
    throw new SyntaxError('研究动态格式暂不可用。')
  return data
}
// Bound both response size and fan-out; never fall back to the unbounded legacy list.
async function pages(items: MandateView[], signal: AbortSignal, previous?: ActivitySnapshot) {
  const result = { ...previous?.pages }
  const pending = items.filter(
    (item) => !previous || previous.pages[item.mandate.mandate_id]?.next_cursor,
  )
  for (let offset = 0; offset < pending.length; offset += 4) {
    signal.throwIfAborted()
    await Promise.all(
      pending.slice(offset, offset + 4).map(async (item) => {
        const id = item.mandate.mandate_id,
          old = previous?.pages[id]
        const next = await page(id, signal, old?.next_cursor)
        if (old?.next_cursor && next.next_cursor === old.next_cursor)
          throw new SyntaxError('研究动态分页暂不可用。')
        result[id] = {
          ...next,
          executions: [
            ...new Map(
              [...(old?.executions ?? []), ...next.executions].map((row) => [
                row.execution_id,
                row,
              ]),
            ).values(),
          ],
        }
      }),
    )
  }
  return result
}
export async function loadActivityMandates(signal: AbortSignal): Promise<ActivitySnapshot> {
  const data = await request<{ items: MandateView[]; next_cursor?: string | null }>(
    'mandate-summaries',
    undefined,
    signal,
  )
  if (!Array.isArray(data.items)) throw new SyntaxError('委托进展格式暂不可用。')
  return { ...data, pages: await pages(data.items, signal), expanded: false }
}
export async function loadMoreActivity(
  data: ActivitySnapshot,
  signal: AbortSignal,
): Promise<ActivitySnapshot> {
  return { ...data, pages: await pages(data.items, signal, data), expanded: true }
}
export function hasMoreActivity(data?: ActivitySnapshot) {
  return !!data && Object.values(data.pages).some((page) => page.next_cursor !== null)
}
/** 判断最近 48 小时范围内是否仍可能有未读出的研究记录（留 1 小时余量避免边界漏判）。 */
export function hasMoreRecentActivity(data: ActivitySnapshot | undefined, now: number) {
  if (!data) return false
  const cutoff = now - 49 * 3600
  return Object.values(data.pages).some((p) => {
    if (p.next_cursor === null) return false
    const last = p.executions.at(-1)
    if (!last) return true
    const stamp = Math.max(last.created_at ?? 0, last.updated_at ?? 0)
    return !Number.isFinite(stamp) || stamp <= 0 || stamp >= cutoff
  })
}
export function activityItems(data?: ActivitySnapshot): MandateView[] {
  return (
    data?.items.map((item) => ({
      ...item,
      activity_executions: data.pages[item.mandate.mandate_id]?.executions ?? [],
    })) ?? []
  )
}
