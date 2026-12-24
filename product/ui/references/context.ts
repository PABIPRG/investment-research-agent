import {
  parseMentions,
  referenceMention,
  referenceSnapshot,
  type MandateReference,
} from '../../mandate-reference.js'
import { request } from '../shared/api.js'
import { mandateName } from '../business-model.js'
import { detailScope } from '../mandates/detail-model.js'
import type { MandateView } from '../mandates/model.js'
export const sourceName = '委托'
const mentions = new Map<string, string>(),
  listeners = new Set<() => void>()
export function primeDraftReferences(text: string) {
  let changed = false
  for (const row of parseMentions(text))
    if (!mentions.has(row.mention.slice(1))) {
      mentions.set(row.mention.slice(1), row.label)
      changed = true
    }
  if (changed) for (const notify of listeners) notify()
}
export async function loadReference(target: MandateReference, signal?: AbortSignal) {
  const item = await request<MandateView>(
    'mandate?id=' + encodeURIComponent(target.mandate),
    undefined,
    signal,
  )
  referenceSnapshot(target, item)
  return item
}
export async function askMandate(mandate: string, execution?: string) {
  const item = await request<MandateView>(
    'mandate?id=' + encodeURIComponent(mandate),
    undefined,
    AbortSignal.timeout(10000),
  )
  const record = execution
    ? item.executions.find((row) => row.execution_id === execution)
    : undefined
  if (execution && !record) throw Error('这次记录暂时无法核对，请查看记录或稍后重试。')
  const target = {
    mandate,
    revision: record?.mandate_revision ?? item.mandate.current_revision,
    ...(execution ? { execution } : {}),
  }
  const saved = referenceSnapshot(target, item)
  const name = saved.version_changed
    ? saved.execution?.price_snapshot?.security || `第 ${target.revision} 版约定`
    : mandateName(item)
  const mention = referenceMention(
    `${name}·${detailScope(record?.scope ? { ...item, revision: { ...item.revision, scope: record.scope } } : item)}${execution ? '·本次研究' : ''}`,
    target,
  )
  primeDraftReferences(mention)
  window.dispatchEvent(
    new CustomEvent('huohuo-ask-mandate', {
      detail: {
        mention,
        question: execution
          ? record && ['failed', 'interrupted'].includes(record.status)
            ? '这次为什么没完成？接下来可以怎么做？'
            : '这次研究现在是什么状态？接下来需要注意什么？'
          : '帮我看看这项委托目前的进展，以及接下来需要关注什么。',
      },
    }),
  )
}
export const referenceLexicon = () => [...mentions.keys()]
export function listenReferenceLexicon(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
