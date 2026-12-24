import {
  evidencePath,
  evidenceRecords,
  executionQuotePath,
  type EvidenceContext,
  type EvidenceOwner,
} from '../source-evidence.js'

import { escape, evidencePage as page, renderEvidence } from './evidence-page.js'
import { evidenceProvenance } from './evidence-provenance.js'

/** Both the answer index and the detail view read the same owned receipt. */
export function createEvidenceReader(address: string, token: string) {
  const base = new URL(address)
  if (
    base.protocol !== 'http:' ||
    base.hostname !== '127.0.0.1' ||
    !base.port ||
    base.pathname !== '/' ||
    base.search ||
    base.hash ||
    base.username ||
    base.password ||
    !token
  )
    throw Error('证据 API 配置无效')
  return async (owner: EvidenceOwner, id: string, signal: AbortSignal) => {
    const session = 'session' in owner ? owner.session : undefined
    const response = await fetch(
      new URL(
        'execution' in owner
          ? `/executions/${owner.execution}/evidence`
          : '/research-tools/evidence',
        base,
      ),
      {
        method: session ? 'POST' : 'GET',
        redirect: 'error',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: session
          ? JSON.stringify({ session_id: session, evidence_id: id, include_context: true })
          : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      },
    )
    if (response.status >= 500) throw Error('证据暂不可读')
    if (!response.ok) return undefined
    const payload = await response.json()
    const receipt = session
      ? payload.result
      : payload.find((row: { evidence_id: string }) => row.evidence_id === id)
    if (receipt?.evidence_id !== id) return undefined
    return {
      receipt: receipt as Record<string, unknown>,
      context: session ? (payload.context as EvidenceContext | undefined) : undefined,
    }
  }
}

/** DSH Connection authenticates the browser before opening the detail view. */
export function createEvidenceView(
  address: string,
  token: string,
  fence: Record<string, string> = {},
) {
  const read = createEvidenceReader(address, token)
  return async (request: Request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.pathname !== evidencePath) return page(405, '请求不支持')
    const query = url.searchParams
    if (
      Object.entries(fence).some(
        ([key, value]) => query.getAll(key).length !== 1 || query.get(key) !== value,
      )
    )
      return page(409, '该证据属于另一个火火连接，请先连接原实例。')
    const id = query.get('id') ?? '',
      path = query.get('path') ?? ''
    const session = query.get('session'),
      execution = query.get('execution')
    if (
      [...query.keys()].some(
        (key) =>
          !['id', 'path', 'session', 'execution', ...Object.keys(fence)].includes(key) ||
          query.getAll(key).length !== 1,
      ) ||
      !/^[a-f0-9]{64}$/.test(id) ||
      path.length > 800 ||
      (session === null) === (execution === null) ||
      (session !== null && (!session || session.length > 200)) ||
      (execution !== null && !/^[a-f0-9-]{36}$/i.test(execution))
    )
      return page(400, '出处链接无效或已失效')

    try {
      const owned = await read(
        session ? { session } : { execution: execution! },
        id,
        request.signal,
      )
      if (!owned) return page(404, '此证据不存在或不属于所选记录')
      const { receipt, context } = owned
      const records = evidenceRecords(receipt, context)
      const selectedPath = path || (execution ? executionQuotePath(receipt) : '')
      const record = records.find((row) => row.path === selectedPath)
      if (!record) return page(404, '此证据没有所选数据项')
      const browse =
        selectedPath === '' && records.length > 1
          ? '<section class="evidence"><h2>留存条目</h2><ul>' +
            records
              .slice(1)
              .map((row) => {
                const selected = new URLSearchParams(query)
                selected.set('path', row.path)
                return `<li><a href="${escape(evidencePath + '?' + selected)}">${escape(row.label)}</a></li>`
              })
              .join('') +
            '</ul></section>'
          : ''
      return renderEvidence(
        record,
        receipt,
        id,
        browse,
        evidenceProvenance(record, receipt, context),
        url.origin,
      )
    } catch {
      return page(503, '暂时无法读取已留存证据')
    }
  }
}
