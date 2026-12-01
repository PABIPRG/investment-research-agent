import { safeSource, time, type Evidence } from '../model.js'
import { sourceName } from './evidence-display.js'

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function BriefNewsLinks({ row }: { row: Evidence }) {
  const scope = record(row?.scope)
  if (scope?.operation !== 'market_brief' || typeof scope.entity_id !== 'string') return null
  const code = /^SEC:CN:A:(\d{6})$/.exec(scope.entity_id)?.[1]
  if (!code) return null
  const values = record(row.values)
  const section = record(record(values?.directed_news)?.[code])
  if (section?.status !== 'ok' && section?.status !== 'empty') return null
  const data = record(section.data)
  if (!data || (data.code !== undefined && data.code !== code) || !Array.isArray(data.items))
    return null
  const links = data.items
    .flatMap((value: unknown) => {
      const entry = record(value)
      if (!entry || typeof entry.title !== 'string' || typeof entry.url !== 'string') return []
      if (entry.code !== undefined && entry.code !== code) return []
      const href = safeSource(entry.url)
      const title = entry.title.replace(/\s+/g, ' ').trim().slice(0, 500)
      if (!href || !title) return []
      const publishedAt =
        typeof entry.published_at === 'string' && Number.isFinite(Date.parse(entry.published_at))
          ? entry.published_at
          : undefined
      const source =
        typeof entry.source === 'string' && entry.source.trim()
          ? sourceName(entry.source.trim())
          : typeof entry.provider === 'string' && entry.provider.trim()
            ? sourceName(entry.provider.trim())
            : '来源未提供'
      return [
        {
          href,
          title,
          publishedAt,
          source,
          unconfirmed: entry.subject_relevance === 'unconfirmed',
        },
      ]
    })
    .slice(0, 5)
  if (!links.length) return null
  return (
    <section aria-label="本次个股新闻原文">
      <strong>本次新闻原文</strong>
      <p>目前仅获取到新闻标题，正文和影响待核实。</p>
      <ul>
        {links.map((entry, index) => (
          <li key={`${entry.href}:${index}`}>
            <a href={entry.href} target="_blank" rel="noreferrer noopener">
              {entry.title} ↗
            </a>
            <p>
              {entry.source} ·{' '}
              {entry.publishedAt ? `发布时间 ${time(entry.publishedAt)}` : '发布时间未提供'}
            </p>
            {entry.unconfirmed && <p>标题未明确关联本股，相关性待核实。</p>}
          </li>
        ))}
      </ul>
    </section>
  )
}
