import { safeSource, time, type Evidence } from '../model.js'
import { sourceReason } from '../mandates/model.js'
import { evidenceTitle, sourceName } from './evidence-display.js'
import { marketQuoteRows } from './market-evidence.js'
import { BriefNewsLinks } from './BriefNewsLinks.js'
import { evidenceRecords } from '../../source-evidence.js'
import css from '../Query.module.css'
export function EvidenceCard({ row, context }: { row: Evidence; context?: string }) {
  const source = safeSource(row.source_url)
  const synthetic =
    row.source_url?.includes('example.invalid') ||
    row.raw?.source?.includes('合成') ||
    row.limitations?.some((x) => x.includes('合成'))
  const metric = row.values?.metric
  const period = row.values?.period
  const quotes = marketQuoteRows(row)
  const filings = row.scope?.operation === 'announcements'
  return (
    <article className={css.evidence}>
      <strong>{evidenceTitle(row)}</strong>
      {context && <p className={css.note}>{context}</p>}
      <p className={css.note}>
        {sourceName(row.raw?.source || row.source)} · 采集于 {time(row.observed_at)}
      </p>
      {synthetic && <p className={css.note}>合成验收资料，不代表真实披露或行情。</p>}
      {row.status !== 'ok' && (
        <p>
          {row.status === 'empty' ? '该来源未返回记录。' : '这份资料尚不可用。'}
          {row.reason && sourceReason(row.reason)}
        </p>
      )}
      {metric && (
        <>
          <p>
            摘要指标：{metric} ·{' '}
            {row.values?.unit === 'source_unspecified' || !row.values?.unit
              ? '单位未核验'
              : `来源单位：${row.values.unit}`}
          </p>
          {row.values?.records?.map((r, i) => (
            <p key={i}>
              {String(r['指标'] || metric)}：{String(period ? (r[period] ?? '未提供') : '未提供')}
              （来源原值）
            </p>
          ))}
        </>
      )}
      {row.values?.price != null && (
        <>
          <dl className={css.quote}>
            <div>
              <dt>报价（元/股）</dt>
              <dd>{row.values.price}</dd>
            </div>
            <div>
              <dt>昨收（元/股）</dt>
              <dd>{row.values.previous_close ?? '—'}</dd>
            </div>
            <div>
              <dt>较昨收变化（%）</dt>
              <dd>{row.values.change_percent ?? '—'}</dd>
            </div>
          </dl>
          <p className={css.note}>
            报价时间：{time(row.data_as_of)}
            {!row.data_as_of && ' · 未标明报价时间，请勿当作实时行情'}
          </p>
        </>
      )}
      {quotes.map((quote, index) => (
        <section key={index} aria-label={`${quote.name}的行情资料`}>
          <strong>{quote.name}</strong>
          <dl className={css.quote}>
            {quote.facts.map((fact) => (
              <div key={fact.label}>
                <dt>{fact.label}</dt>
                <dd>{fact.value}</dd>
              </div>
            ))}
          </dl>
          <p className={css.note}>
            报价时间：{time(quote.asOf)}
            {!quote.asOf && ' · 未标明可核对的报价时间'}
            {quote.stale && ' · 行情时间暂无法确认，请勿当作当前最新价'}
          </p>
        </section>
      ))}
      {row.values?.profile?.map((r, i) => (
        <dl key={i}>
          {Object.entries(r).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{String(v ?? '—')}</dd>
            </div>
          ))}
        </dl>
      ))}
      <BriefNewsLinks row={row} />
      {filings && row.status === 'ok' && <AnnouncementLinks row={row} />}
      {row.limitations?.map((x, i) => (
        <p className={css.note} key={i}>
          {x}
        </p>
      ))}
      {source ? (
        <a href={source} target="_blank" rel="noreferrer noopener">
          打开资料来源 ↗
        </a>
      ) : (
        <p className={css.note}>
          {filings || row.scope?.operation === 'market_brief'
            ? '以上为本次留存资料。'
            : '该来源未提供外部链接，以上为当时保存的内容。'}
        </p>
      )}
      <details className={css.meta}>
        <summary>排查信息（可选）</summary>
        <p>资料编号：{row.evidence_id}</p>
        <p>执行批次：{row.attempt_id}</p>
      </details>
    </article>
  )
}

function AnnouncementLinks({ row }: { row: Evidence }) {
  const records = evidenceRecords({ ...row }).filter((entry) => entry.kind === 'announcement')
  if (!records.length)
    return (
      <p>{row.values?.items?.length === 0 ? '本次查询范围内未返回公告。' : '公告清单待核对。'}</p>
    )
  return (
    <section aria-label="本次公司公告">
      <ul>
        {records.map(({ path, label, original, sourceAt }) => (
          <li key={path}>
            {original ? (
              <a href={original} target="_blank" rel="noreferrer noopener">
                {label} ↗
              </a>
            ) : (
              label
            )}
            <p>{sourceAt ? `发布时间 ${time(sourceAt)}` : '发布时间待核对'}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}
