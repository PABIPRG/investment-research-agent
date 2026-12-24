/** Shared bounded read parameters; caller identity always comes from the host. */
export const researchStatuses = ['queued', 'running', 'succeeded', 'failed', 'interrupted', 'cancelled'] as const
export interface ResearchListQuery { status?: string; before?: string; category?: 'once' }
export function executionListQuery(input: unknown): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !['status', 'before', 'category'].includes(key))) throw Error('研究查询参数无效')
  const value = input as ResearchListQuery
  if (Object.hasOwn(value, 'category') && value.category !== 'once') throw Error('研究分类无效')
  if (Object.hasOwn(value, 'status') && (typeof value.status !== 'string' || !researchStatuses.some(s => s === value.status))) throw Error('研究状态无效')
  if (Object.hasOwn(value, 'before') && (typeof value.before !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.before))) throw Error('研究分页位置无效')
  const query = new URLSearchParams()
  if (value.status) query.set('status', value.status)
  if (value.before) query.set('before', value.before)
  if (value.category) query.set('category', value.category)
  return query.size ? '?' + query : ''
}
