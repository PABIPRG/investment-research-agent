import type { EvidenceRecord } from '../source-evidence.js'
import { evidenceOriginLabel, type EvidenceProvenance } from './evidence-provenance.js'
import { evidenceSelectionScriptPath } from './selection/evidence-script.js'

export const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!,
  )

const styles = `
  :root{color-scheme:light dark;--canvas:light-dark(#f5f6f7,#28282b);--paper:light-dark(#fff,#151517);--ink:light-dark(#0f1115,#f9fafb);--quiet:light-dark(#61666b,#b6b6ba);--rule:light-dark(#0000001a,#ffffff1f);--link:light-dark(#315ed0,#99b2ff);--action:var(--ink)}
  *{box-sizing:border-box}
  body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",Arial,sans-serif}
  main{max-width:48rem;margin:0 auto;padding:clamp(.75rem,2.4vw,2.5rem) clamp(1.25rem,4vw,2rem)}
  article{overflow-wrap:anywhere}
  header>p{margin:0 0 .75rem;color:var(--quiet);font-size:.875rem}
  h1{margin:0;font-size:clamp(1.25rem,3vw,1.65rem);line-height:1.4;font-weight:500}
  h2{font-weight:500;margin:0 0 .5rem;font-size:1rem}
  .byline{margin:1rem 0 0;color:var(--quiet);display:flex;flex-wrap:wrap;gap:.15rem 1rem;font-size:.875rem}
  .origin{display:inline-block;border:1px solid var(--rule);border-radius:12px;padding:.05rem .5rem;color:var(--quiet);font-size:.8rem}
  .provenance{margin:.5rem 0 0}
  .evidence{margin:1.5rem 0 0;padding-top:1.1rem;border-top:1px solid var(--rule)}
  .evidence p{margin:.35rem 0;white-space:pre-wrap}
  .quote{font-size:2rem;font-weight:500;font-variant-numeric:tabular-nums;line-height:1.3}
  .unit{font-size:1rem;font-weight:400}
  .quiet{color:var(--quiet)}
  .original{display:inline-flex;align-items:center;min-height:44px;margin-top:1.25rem;padding:.4rem .9rem;border-radius:12px;background:var(--action);color:var(--paper);text-decoration:none}
  a{color:var(--link);text-underline-offset:.18em}
  :focus-visible{outline:2px solid var(--link);outline-offset:2px}
  a:focus-visible,summary:focus-visible{text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:.2em}
  details{border-top:1px solid var(--rule);margin-top:1.5rem;padding-top:.55rem}
  summary{cursor:pointer;color:var(--quiet);padding:.35rem 0;min-height:44px;font-size:.875rem}
  dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:.4rem .8rem;font-size:.875rem}
  dt{color:var(--quiet)}
  dd{margin:0}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;background:var(--canvas);border-radius:8px;padding:.75rem;font-size:.8rem}
  ul{padding-left:1.2rem}
  .hh-sel-bar{position:fixed;z-index:2147483647;display:inline-flex;align-items:center;gap:4px;padding:4px;border:1px solid var(--rule);border-radius:12px;background:var(--paper);box-shadow:0 10px 28px rgba(15,23,42,.14),0 2px 6px rgba(15,23,42,.08);user-select:none}
  .hh-sel-bar[hidden]{display:none}
  .hh-sel-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:30px;padding:0 12px;border:0;border-radius:12px;background:transparent;color:var(--ink);font:500 13px/1 inherit;white-space:nowrap;cursor:pointer}
  .hh-sel-btn:hover,.hh-sel-btn:focus-visible{background:var(--canvas);outline:none}
  .hh-sel-primary{background:var(--action);color:var(--paper)}
  .hh-sel-primary:hover,.hh-sel-primary:focus-visible{background:var(--action);filter:brightness(1.08);color:var(--paper)}
  .hh-sel-sep{width:1px;height:16px;background:var(--rule)}
  .hh-sel-toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);margin:0;padding:8px 14px;border-radius:12px;background:var(--ink);color:var(--paper);font-size:13px;box-shadow:0 10px 28px rgba(15,23,42,.22);z-index:2147483647}
  .hh-sel-toast[hidden]{display:none}
`

export function evidencePage(
  status: number,
  title: string,
  body = '',
  type = '资料出处',
  evidenceContext?: string,
) {
  const scriptTag =
    status === 200 ? `<script src="${evidenceSelectionScriptPath}" defer></script>` : ''
  const contextAttr = evidenceContext ? ` data-evidence-context="${escape(evidenceContext)}"` : ''
  return new Response(
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)} | 火火</title><style>${styles}</style></head><body data-evidence-status="${status}" data-evidence-title="${escape(title)}"${contextAttr}><main><article><header><p>火火 / ${escape(type)}</p><h1>${escape(title)}</h1></header>${body}</article></main>${scriptTag}</body></html>`,
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )
}

function dateLabel(value?: string) {
  if (!value) return undefined
  if (/^\d{4}-\d{2}-\d{2}$/.test(value))
    return value.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1年$2月$3日')
  // Do not invent a time zone for source timestamps that omit one.
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return value.replace('T', ' ')
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return undefined
  return (
    new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'Asia/Shanghai',
    }).format(date) + '（北京时间）'
  )
}

export function renderEvidence(
  record: EvidenceRecord,
  receipt: Record<string, unknown>,
  id: string,
  browse: string,
  provenance: EvidenceProvenance,
  siteOrigin: string,
) {
  const row = (record.value ?? {}) as Record<string, unknown>
  const text = (value: unknown) =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined
  const disclosure = record.kind === 'announcement' || record.kind === 'official'
  const quote = record.kind === 'quote'
  const news = record.kind === 'news'
  const type = {
    announcement: '公告出处',
    official: '政策文件出处',
    quote: '行情依据',
    news: '新闻出处',
    report: '研报出处',
    generic: '资料出处',
  }[record.kind]
  const title =
    quote && text(row.code) && record.label !== row.code
      ? `${record.label}（${row.code}）`
      : record.label
  const sourceAt = dateLabel(record.sourceAt)
  const collectedAt = dateLabel(record.collectedAt)
  const byline = [
    provenance.origin && `<span class="origin">${evidenceOriginLabel[provenance.origin]}</span>`,
    record.simulated && '<span class="origin">模拟行情</span>',
    sourceAt &&
      `<span>${quote ? '报价时间' : news || disclosure ? '发布于' : '资料时间'} ${escape(sourceAt)}</span>`,
  ]
    .filter((value): value is string => Boolean(value))
    .join('')
  const excerpt = record.excerpt
  const priceUnit = (row.units as Record<string, unknown> | undefined)?.price ?? row.price_unit
  const price =
    typeof row.price === 'number' && Number.isFinite(row.price)
      ? String(row.price)
      : typeof row.price === 'string' && /^\d+(?:\.\d+)?$/.test(row.price)
        ? row.price
        : undefined
  let body: string
  if (quote) {
    body = price
      ? `<p class="quote">${escape(price)} <span class="unit">${priceUnit === 'point' ? '点' : priceUnit === 'CNY/share' ? '元/股' : '单位待核对'}</span></p>`
      : '<p>当次没有留存可用报价。</p>'
    body += `<p class="quiet">${row.stale === true ? '该报价当时已过期。' : '这是当次留存的报价。'}${collectedAt ? `采集于 ${escape(collectedAt)}。` : ''}</p>`
  } else if (excerpt && excerpt !== record.label) {
    body = `<p>${escape(excerpt)}</p>`
  } else if (disclosure || news) {
    body = `<p>火火当时留存了${record.kind === 'official' ? '政策文件' : disclosure ? '公告' : '新闻'}标题${record.original ? '和原文链接' : ''}，正文未随这条记录留存。</p>`
  } else {
    const value =
      text(row.value) ?? (typeof row.value === 'number' ? String(row.value) : text(record.value))
    body = value ? `<p>${escape(value)}</p>` : '<p>可查看这次引用的留存条目和原始记录。</p>'
  }
  const warnings = receipt.warnings ?? receipt.limitations
  const notes = Array.isArray(warnings)
    ? warnings
        .flatMap((value) => (text(value) ? [`<p class="quiet">${escape(value)}</p>`] : []))
        .join('')
    : ''
  const externalLinkLabel = (href: string) =>
    new URL(href).origin !== siteOrigin ? ' <span class="origin">外部链接</span>' : ''
  const original = record.original
    ? `<p><a class="original" href="${escape(record.original)}" target="_blank" rel="noopener noreferrer">${record.kind === 'official' ? '打开政策原文' : disclosure ? '打开公告原文' : news ? '打开新闻原文' : '打开研报原文'}</a>${externalLinkLabel(record.original)}</p>`
    : ''
  const channel =
    record.channel && record.channel !== record.original
      ? `<p><a href="${escape(record.channel)}" target="_blank" rel="noopener noreferrer">${new URL(record.channel).pathname === '/' && !new URL(record.channel).search ? '查看渠道主页' : '查看采集渠道'}</a>${externalLinkLabel(record.channel)}</p>`
      : ''
  const fields = (entries: [string, string | undefined][]) =>
    entries
      .flatMap(([key, value]) =>
        value ? [`<dt>${escape(key)}</dt><dd>${escape(value)}</dd>`] : [],
      )
      .join('')
  const attribution = fields([
    [provenance.origin === 'internal' ? '记录来源' : '数据提供方', provenance.provider],
    ['发布方', record.publisher !== provenance.provider ? record.publisher : undefined],
    ['火火工具', provenance.tool],
  ])
  const details = fields([
    ['采集接口', provenance.adapter],
    ['工具标识', provenance.toolId],
    ['采集时间', collectedAt],
    ['原文位置', record.location],
    ['证据编号', id],
  ])
  const evidenceProvider = provenance.provider ?? record.publisher
  const evidenceContext = JSON.stringify({
    kind: 'evidence',
    id,
    name: title,
    ...(evidenceProvider ? { provider: evidenceProvider } : {}),
    ...(provenance.tool ? { tool: provenance.tool } : {}),
  })
  return evidencePage(
    200,
    title,
    `
    ${byline ? `<p class="byline">${byline}</p>` : ''}
    ${attribution ? `<dl class="provenance">${attribution}</dl>` : ''}
    ${['unavailable', 'error', 'empty'].includes(String(receipt.status)) ? '<p>这次未取得可用的来源数据。</p>' : ''}
    <section class="evidence"><h2>${quote ? '当次留存报价' : '火火留存了什么'}</h2>${body}</section>
    ${original}${channel}${browse}
    <details><summary>查看记录详情</summary><dl>${details}</dl>${notes}<pre>${escape(JSON.stringify(record.value, null, 2))}</pre></details>
  `,
    type,
    evidenceContext,
  )
}
