/** Project references from saved result data. Paths address that receipt only. */
type RecordValue = Record<string, unknown>
export type EvidenceContext = { tool_id?: string; operation?: string }
type EvidenceKind = 'news' | 'announcement' | 'official' | 'quote' | 'report' | 'generic'

export type EvidenceRecord = {
  kind: EvidenceKind
  publisher?: string
  channel?: string
  excerpt?: string
  simulated?: boolean

  path: string
  label: string
  provider?: string
  sourceAt?: string
  collectedAt?: string
  original?: string
  location?: string
  value: unknown
}
export const evidencePath = '/api/huohuo/source-evidence'
export const answerEvidencePath = '/api/huohuo/answer-evidence'

function object(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as RecordValue)
    : undefined
}
function firstText(...values: unknown[]) {
  return values.find((value): value is string => typeof value === 'string' && !!value.trim())
}
function sourceLink(...values: unknown[]) {
  for (const value of values) {
    if (typeof value !== 'string') continue
    try {
      const url = new URL(value)
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password)
        return url.href
    } catch {}
  }
}

// Only link the exact, saved issuer and publication from a normalized filing receipt.
function filingLink(data?: RecordValue, row?: RecordValue) {
  const code = firstText(data?.code)
  const issuer = firstText(data?.issuer)
  const id = firstText(row?.announcement_id)
  if (!code || !issuer || !id) return
  const query = new URLSearchParams({ stockCode: code, orgId: issuer, announcementId: id })
  const expected = 'https://www.cninfo.com.cn/new/disclosure/detail?' + query
  return row?.url === expected ? expected : undefined
}

function evidenceKind(
  tool: string | undefined,
  operation: string | undefined,
  path: string,
): EvidenceKind {
  if (operation === 'brief' || operation === 'market_brief') {
    if (path.startsWith('/news/data/items/')) return 'news'
    if (path.startsWith('/quotes/data/items/') || path.startsWith('/indices/data/items/'))
      return 'quote'
    return 'generic'
  }
  if (operation === 'quote_snapshot') return 'quote'
  if (operation === 'quotes' || operation === 'market_quote')
    return path.startsWith('/items/') ? 'quote' : 'generic'
  if (operation === 'news') return path.startsWith('/items/') ? 'news' : 'generic'
  if (operation === 'announcements') return /^\/items\/\d+$/.test(path) ? 'announcement' : 'generic'
  if (tool === 'research_report_document_lookup' || tool === 'research_report_lookup')
    return 'report'
  if (!path.startsWith('/records/')) return 'generic'
  switch (tool) {
    case 'market_news_lookup':
      return 'news'
    case 'announcement_document_lookup':
    case 'announcement_search':
      return 'announcement'
    case 'official_document_search':
      return 'official'
    default:
      return 'generic'
  }
}

export function evidenceRecords(receipt: RecordValue, context?: EvidenceContext): EvidenceRecord[] {
  const root = receipt.values ?? receipt.data
  const raw = object(receipt.raw)
  const tool = firstText(context?.tool_id, receipt.tool_id)
  const operation = firstText(context?.operation, object(receipt.scope)?.operation)
  function record(
    value: unknown,
    path: string,
    fallback: string,
    envelope?: RecordValue,
  ): EvidenceRecord {
    const row = object(value)
    const data = object(root)
    const kind = evidenceKind(tool, operation, path)
    const official = kind === 'official'
    const news = kind === 'news'
    const announcement = kind === 'announcement'
    const report = kind === 'report'
    const reportBody = tool === 'research_report_document_lookup'
    const title =
      official || news
        ? row?.['标题']
        : announcement
          ? row?.['公告标题']
          : report
            ? row?.['报告名称']
            : undefined
    const publisher = official
      ? firstText(row?.['发布机构'])
      : news
        ? firstText(row?.source, row?.['来源'])
        : announcement
          ? firstText(row?.['公告发布主体'], row?.['股票简称'], row?.['简称'])
          : report
            ? firstText(row?.['机构'], data?.institution)
            : undefined
    const original = news
      ? sourceLink(row?.url, row?.['链接'])
      : announcement
        ? operation === 'announcements' ? filingLink(data, row) : sourceLink(row?.['公告链接'])
        : official
          ? sourceLink(row?.['链接'])
          : report
            ? sourceLink(reportBody ? data?.source_url : row?.['报告PDF链接'])
            : undefined
    return {
      kind,
      path,
      label:
        firstText(title, row?.label, row?.title, row?.name, row?.['名称'], row?.code) ??
        (typeof row?.page === 'number' ? `第 ${row.page} 页` : fallback),
      publisher,
      provider: firstText(
        row?.provider,
        news ? undefined : row?.source,
        envelope?.source,
        raw?.source,
        receipt.source,
      ),
      sourceAt: firstText(
        row?.published_at,
        row?.as_of,
        row?.['公告时间'],
        row?.['发布时间'],
        row?.['发布日期'],
        row?.['日期'],
        row?.date,
        envelope?.as_of,
        receipt.data_as_of,
        receipt.as_of,
      ),
      collectedAt: firstText(
        row?.observed_at,
        envelope?.observed_at,
        receipt.observed_at,
        receipt.fetched_at,
      ),
      original,
      channel: reportBody
        ? undefined
        : sourceLink(
            row?.source_url,
            envelope?.source_url,
            data?.source_url,
            receipt.source_url,
            receipt.source,
          ),
      excerpt: firstText(
        row?.content,
        row?.summary,
        row?.text,
        news ? row?.['内容'] : undefined,
        official ? row?.['摘要'] : undefined,
      ),
      simulated:
        (kind === 'quote' || (path === '' && (operation === 'quotes' || operation === 'market_quote'))) &&
        (row?.simulated === true || raw?.simulated === true || receipt.simulated === true),
      location: firstText(
        row?.location,
        reportBody && typeof row?.page === 'number' ? `第 ${row.page} 页` : undefined,
      ),
      value,
    }
  }
  const records = [record(root ?? receipt, '', '本次留存资料')]
  // Containers are an open shape. Follow nested object sections (e.g. briefs) and
  // use exact array indices; scalar tables and new providers retain the root receipt.
  function visit(value: unknown, path: string, envelope?: RecordValue) {
    if (path.split('/').length > 8 || records.length >= 501) return
    if (Array.isArray(value)) {
      for (const [index, row] of value.entries()) {
        if (records.length >= 501) break
        if (object(row) || typeof row === 'string')
          records.push(record(row, `${path}/${index}`, `留存记录 ${records.length}`, envelope))
      }
      return
    }
    const fields = object(value)
    if (!fields) return
    for (const [key, child] of Object.entries(fields))
      if (key.length <= 80)
        visit(child, `${path}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, fields)
  }
  visit(root, '')
  return records
}

/** Only promote a single, matching index quote from the execution's own receipt. */
export function executionQuotePath(receipt: RecordValue): string {
  const scope = object(receipt.scope)
  const items = object(receipt.values)?.items
  if (scope?.operation !== 'market_quote' || typeof scope.entity_id !== 'string' ||
      !scope.entity_id.startsWith('INDEX:') || !Array.isArray(items) || items.length !== 1)
    return ''
  const row = object(items[0])
  return row?.index_id === scope.entity_id && object(row.units)?.price === 'point'
    ? '/items/0' : ''
}

export type EvidenceOwner = { session: string } | { execution: string }
export function evidenceHref(owner: EvidenceOwner, id: string, path = '') {
  return evidencePath + '?' + new URLSearchParams({ ...owner, id, path })
}
export function citationLinks(
  receipt: RecordValue,
  owner: EvidenceOwner,
  origin?: string,
  context?: EvidenceContext,
) {
  const id = receipt.evidence_id
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return []
  return evidenceRecords(receipt, context)
    .slice(0, 81)
    .map(({ path, label, original }) => {
      const href = evidenceHref(owner, id, path)
      return {
        path,
        label,
        href: origin ? new URL(href, origin).href : href,
        ...(original ? { original } : {}),
      }
    })
}
