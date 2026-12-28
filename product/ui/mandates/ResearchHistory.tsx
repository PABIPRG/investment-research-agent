import { EmptyHistory } from './EmptyHistory.js'
import { evidenceHref } from '../../source-evidence.js'
import { AskMandate } from '../references/AskMandate.js'
import { time } from '../model.js'
import { MandateEvidence } from './MandateEvidence.js'
import { researchFinding, sourceName } from '../shared/evidence-display.js'
import css from '../Query.module.css'
import detail from './History.module.css'
import { statuses, type MandateView, type PriceSnapshot } from './model.js'
export function ResearchHistory({
  current,
  returnExecution,
}: {
  current: MandateView
  returnExecution?: string
}) {
  const snapshots = new Map(
    current.results?.flatMap(({ structured_result: result }) =>
      result.execution_id && result.price_snapshot
        ? [[result.execution_id, result.price_snapshot] as const]
        : [],
    ),
  )
  if (!current.executions.length) return <EmptyHistory section="research" current={current} />
  const record = (x: Execution, ask: boolean) => {
    const finding = researchFinding(x.result)
    const conclusion = x.research_conclusion
    const evidence = current.evidence.filter((e) => x.result?.evidence_ids?.includes(e.evidence_id))
    const references = x.result?.evidence_ids || []
    const snapshot = snapshots.get(x.execution_id)
    const quote = snapshot && x.status === 'succeeded' ? snapshot : undefined
    const pending = ['queued', 'running'].includes(x.status)
    return (
      <article
        className={css.evidence}
        key={x.execution_id}
        id={`execution-${x.execution_id}`}
        tabIndex={-1}
        aria-label={x.execution_id === returnExecution ? '本次回访的研究记录' : '研究记录'}
      >
        <div className={css.rowHeading}>
          <strong>
            {quote
              ? snapshotTitle(quote)
              : pending
                ? statuses[x.status]
                : conclusion?.title || finding.title}
          </strong>
          <time className={css.note}>{time(x.updated_at)}</time>
        </div>
        <p className={conclusion ? detail.researchConclusion : css.preview}>
          {quote
            ? quoteDetail(quote, x.updated_at)
            : conclusion?.body ||
              (pending
                ? '研究结果尚未生成，完成后再查看结论。'
                : ['failed', 'interrupted'].includes(x.status)
                  ? '本次没有完成，完整说明与已有资料保留在下方。'
                  : finding.detail)}
        </p>
        {x.result?.review_note && <p className={css.note}>{x.result.review_note}</p>}
        {!quote && (
          <p className={css.note}>
            {statuses[x.status] || '状态待核对'} ·{' '}
            {x.mandate_revision ? `第 ${x.mandate_revision} 版约定` : '约定版本未记录'}
            {current.baseline?.execution_id === x.execution_id
              ? ' · 当前用于后续比较的参照结果'
              : ''}{' '}
            · {references.length} 份引用资料
          </p>
        )}
        {ask && ['failed', 'interrupted'].includes(x.status) && (
          <AskMandate mandate={current.mandate.mandate_id} execution={x.execution_id} />
        )}
        <details className={css.readMore} open={x.execution_id === returnExecution}>
          <summary>{snapshot ? '查看这次检查的报价与依据' : '查看这次研究的内容与依据'}</summary>
          <div className={css.readBody}>
            {!conclusion && !quote && (
              <>
                <h4>保存的研究摘要</h4>
                <p>{x.result?.summary || x.result?.error || '本次没有保存研究摘要。'}</p>
              </>
            )}
            {snapshot && <HistoricalPrice snapshot={snapshot} />}
            <h4>本次引用资料</h4>
            {references.length ? (
              <>
                <ul>
                  {references.map((id, index) => (
                    <li key={id}>
                      <a
                        href={evidenceHref({ execution: x.execution_id }, id)}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        查看本次留存依据 {index + 1}
                      </a>
                    </li>
                  ))}
                </ul>
                {evidence.length > 0 && (
                  <MandateEvidence current={{ ...current, evidence }} inline />
                )}
              </>
            ) : (
              <p className={css.note}>本次没有关联到可展示的资料。</p>
            )}
            <details className={css.meta}>
              <summary>排查信息（可选）</summary>
              {quote && x.result?.summary && <p>{x.result.summary}</p>}
              <p>记录编号：{x.execution_id}</p>
            </details>
          </div>
        </details>
      </article>
    )
  }
  return (
    <section aria-label="每次研究的内容与依据">
      {failureRuns(current.executions).map((run) =>
        run.length === 1 ? (
          record(run[0], true)
        ) : (
          <div key={run[0].execution_id}>
            {record(run[0], true)}
            <details
              className={css.readMore}
              open={run.slice(1).some((x) => x.execution_id === returnExecution)}
            >
              <summary>更早还有 {run.length - 1} 次未完成</summary>
              {run.slice(1).map((x) => record(x, false))}
            </details>
          </div>
        ),
      )}
    </section>
  )
}

type Execution = MandateView['executions'][number]
/** Fold consecutive unfinished runs that share a headline under the same agreement version. */
function failureRuns(rows: Execution[]) {
  const runs: Execution[][] = []
  const reason = (x: Execution) =>
    ['failed', 'interrupted'].includes(x.status)
      ? `${x.mandate_revision}:${x.research_conclusion?.title || researchFinding(x.result).title}`
      : undefined
  for (const x of rows) {
    const last = runs.at(-1)
    const key = reason(x)
    if (last && key && reason(last[0]) === key) last.push(x)
    else runs.push([x])
  }
  return runs
}

function snapshotTitle(snapshot: PriceSnapshot) {
  if (snapshot.state === 'met') return '已达到提醒条件'
  if (snapshot.state === 'unmet') return '未达到提醒条件'
  return '暂时无法判断是否达到条件'
}

function quoteDetail(snapshot: PriceSnapshot, checkedAt: Execution['updated_at']) {
  const value =
    snapshot.price == null
      ? '缺少可核对的报价'
      : snapshot.price +
        (snapshot.unit === 'point' ? ' 点' : snapshot.unit === 'CNY/share' ? ' 元/股' : '')
  const delayed = snapshot.source_stale || snapshot.delayed
  return [
    value,
    delayed ? '报价过期或有延迟' : undefined,
    snapshot.source ? sourceName(snapshot.source) : undefined,
    snapshot.source_at && time(snapshot.source_at) !== time(checkedAt)
      ? '报价时间 ' + time(snapshot.source_at)
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
}

function HistoricalPrice({ snapshot }: { snapshot: PriceSnapshot }) {
  const index = snapshot.unit === 'point'
  const heading = index ? '本次指数点位快照' : '本次价格条件快照'
  const state = { met: '条件满足', unmet: '条件未满足', unknown: '条件待核实' }[snapshot.state]
  const delay =
    snapshot.source_stale === true || snapshot.delayed === true
      ? '已过期或有延迟'
      : snapshot.delayed === false
        ? '来源标记无延迟'
        : '来源未标明延迟'
  const rows = [
    [index ? '指数' : '证券', snapshot.security],
    ['行情提供方', snapshot.source ? sourceName(snapshot.source) : '未记录'],
    ['行情字段', index ? '指数点位' : '价格（price）'],
    [
      '比较采用的报价',
      snapshot.price == null ? '未知' : `${snapshot.price} ${index ? '点' : '元/股'}`,
    ],
    ['报价时间', snapshot.source_at ? time(snapshot.source_at) : '未记录'],
    ['延迟状态', delay],
    ['采集时间', snapshot.observed_at ? time(snapshot.observed_at) : '未记录'],
    ['比较时间', snapshot.compared_at ? time(snapshot.compared_at) : '未完成可核对的比较'],
    [`第 ${snapshot.revision} 版已确认规则`, snapshot.rule],
  ]
  return (
    <section aria-label={heading}>
      <h4>
        {heading} · {state}
      </h4>
      <dl className={css.quote}>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
