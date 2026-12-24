import type { MandateCandidate } from './types.js'
import { parseMentions, referenceMention } from '../../mandate-reference.js'
import { mandateName } from '../business-model.js'
import { detailScope } from '../mandates/detail-model.js'
import { mandateCode, statuses, type MandateView } from '../mandates/model.js'
import { request } from '../shared/api.js'

/** Empty/error rows are real navigation/retry actions, never pretend references. */
export async function loadMandateCandidates(
  query: string,
  signal: AbortSignal,
): Promise<readonly MandateCandidate[]> {
  const exact = parseMentions('@' + query)[0]
  if (exact) return [{ kind: 'reference', label: exact.label, reference: exact.mention }]
  let data: { items: MandateView[] }
  try {
    data = await request(
      'mandate-summaries',
      undefined,
      AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    )
  } catch (error) {
    if (signal.aborted) throw error
    return [{ kind: 'action', label: '重新加载委托', message: '委托暂时加载不了', action: 'retry' }]
  }
  if (!data.items.length)
    return [
      { kind: 'action', label: '查看我的委托', message: '还没有可引用的委托', action: 'mandates' },
    ]
  const q = query.trim().toLowerCase()
  const matches = data.items.filter((item) =>
    `${mandateName(item)} ${mandateCode(item) ?? ''} ${item.revision.goal} ${item.revision.scope.entity_id}`
      .toLowerCase()
      .includes(q),
  )
  if (!matches.length)
    return [
      {
        kind: 'action',
        label: '清除搜索，查看全部委托',
        message: '没有找到匹配的委托',
        action: 'clear',
      },
    ]
  const names = new Map<string, number>()
  return matches.slice(0, 8).map((item) => {
    const base = `${mandateName(item)}·${detailScope(item)}`
    const index = (names.get(base) || 0) + 1
    names.set(base, index)
    const label = index === 1 ? base : `${base}（同名委托${index}）`
    return {
      kind: 'reference' as const,
      label,
      section: matches.length > 8 ? '委托 · 输入名称、代码或目标缩小范围' : undefined,
      description:
        (statuses[item.mandate.status] || '状态待核对') + ' · ' + item.revision.goal.slice(0, 48),
      reference: referenceMention(label, {
        mandate: item.mandate.mandate_id,
        revision: item.mandate.current_revision,
      }),
    }
  })
}
