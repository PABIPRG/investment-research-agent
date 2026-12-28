import { request } from '../shared/api.js'
import type { MandateView } from './model.js'

type SummaryPage = { items: MandateView[]; next_cursor?: string | null }

export async function refreshMandate(
  data: { items: MandateView[] },
  id: string,
  signal: AbortSignal,
) {
  const index = data.items.findIndex((row) => row.mandate.mandate_id === id)
  try {
    const row = await request<MandateView>(
      'mandate-summary?id=' + encodeURIComponent(id),
      undefined,
      signal,
    )
    if (row?.mandate?.mandate_id !== id) throw new SyntaxError('委托详情与所选记录不符。')
    const items = data.items.slice()
    items[index < 0 ? items.length : index] = row
    return { items }
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error
    return { items: data.items.filter((_, i) => i !== index) }
  }
}

// Publish a complete snapshot so search, counts and filters agree even past the first 50 records.
// A page of filtered-out internal mandates may be empty and still have a continuation.
export async function readMandateSummaries(signal: AbortSignal) {
  const items = new Map<string, MandateView>()
  const cursors = new Set<string>()
  let path = 'mandate-summaries'
  for (;;) {
    signal.throwIfAborted()
    const page = await request<SummaryPage>(path, undefined, signal)
    if (!Array.isArray(page?.items)) throw new SyntaxError('委托列表格式暂不可用。')
    for (const item of page.items) {
      const id = item.mandate.mandate_id
      if (!items.has(id)) items.set(id, item)
    }
    const after = page.next_cursor
    if (after == null) return { items: [...items.values()] }
    if (typeof after !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(after) || cursors.has(after))
      throw new SyntaxError('委托分页格式暂不可用。')
    cursors.add(after)
    path = 'mandate-summaries?after=' + after
  }
}
