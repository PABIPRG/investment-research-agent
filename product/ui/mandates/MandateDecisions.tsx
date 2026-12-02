import { time } from '../model.js'
import { AskMandate } from '../references/AskMandate.js'
import { channelLabels, decisionText, deliveryLabels } from '../notifications/model.js'
import { MandateEvidence } from './MandateEvidence.js'
import { sourceName } from '../shared/evidence-display.js'
import css from '../Query.module.css'
import { sourceReason, type MandateView } from './model.js'
import { contactOutcome } from './readable-model.js'
import { decisionPresentation } from './decision-presentation.js'
import detail from './Decisions.module.css'
export function MandateDecisions({
  current,
  returnDecision,
}: {
  current: MandateView
  returnDecision?: string
}) {
  return (
    <section aria-label="复核与提醒记录">
      {!current.decisions?.length && <p className={css.note}>还没有复核与提醒记录。</p>}
      {current.decisions?.map((d) => {
        const view = decisionPresentation(current, d)
        const { linked } = view
        const conclusion = d.research_conclusion
        const deliveries =
          current.notifications?.filter((n) => n.decision_id === d.decision_id) || []
        const reason = linked.result?.judgements?.notable_change?.reason
        const message =
          current.notifications?.find((n) => n.decision_id === d.decision_id)?.message_body ||
          reason ||
          decisionText(d.detail, d.reason_code)
        const version = (
          <p className={css.note}>
            本次约定：{d.mandate_revision ? `第 ${d.mandate_revision} 版` : '版本未记录'}
          </p>
        )
        const deliveryStatus = (
          <>
            <p className={css.note}>提醒安排：{contactOutcome(d.decision)}</p>
            <div className={detail.deliveries} aria-label="本次送达状态">
              {deliveries.map((n) => (
                <span key={`${n.decision_id}:${n.channel}`}>
                  {channelLabels[n.channel] || '联系渠道'} ·{' '}
                  {deliveryLabels[n.status] || '送达状态待核对'}
                </span>
              ))}
              {!deliveries.length && ['send', 'aggregate'].includes(d.decision) && (
                <span>尚无本次投递记录，送达状态待核对。</span>
              )}
            </div>
          </>
        )
        return (
          <article
            className={detail.decision}
            key={d.decision_id}
            id={d.decision_id}
            tabIndex={-1}
            aria-label={d.decision_id === returnDecision ? '本次回访的复核记录' : '复核记录'}
          >
            <div className={css.rowHeading}>
              <h4 className={detail.decisionTitle}>{conclusion?.title || view.title}</h4>
              <time className={css.note}>{time(d.created_at)}</time>
            </div>
            {conclusion ? (
              <>
                <p className={detail.researchConclusion}>{conclusion.body}</p>
                {conclusion.truncated && linked.result?.summary && (
                  <details className={css.readMore}>
                    <summary>查看完整研究摘要</summary>
                    <p className={css.readBody}>{linked.result.summary}</p>
                  </details>
                )}
              </>
            ) : (
              <>
                {version}
                <p>{view.explanation}</p>
                {!!view.conditions.length && (
                  <ul className={detail.decisionFacts}>
                    {view.conditions.map((condition, i) => (
                      <li key={i}>{condition}</li>
                    ))}
                  </ul>
                )}
                {!!view.conditions.length && linked.evidence.length === 1 && (
                  <p className={css.note}>
                    来源：{sourceName(linked.evidence[0].raw?.source || linked.evidence[0].source)}{' '}
                    · 数据时间：{time(linked.evidence[0].data_as_of)}
                  </p>
                )}
                <div className={detail.decisionNext}>
                  <div>
                    <strong>你需要做什么</strong>
                    <span>{view.next}</span>
                  </div>
                  {d.condition_result !== 'unmet' && (
                    <AskMandate
                      mandate={current.mandate.mandate_id}
                      execution={linked.result?.execution_id}
                      tone="secondary"
                      label="带这条记录问火火"
                    />
                  )}
                </div>
                {deliveryStatus}
                <details className={css.readMore}>
                  <summary>查看本次完整内容</summary>
                  <p className={css.readBody}>{message}</p>
                </details>
              </>
            )}
            {linked.evidence.length ? (
              <details className={css.readMore}>
                <summary>查看本次依据 · {linked.evidence.length} 份资料</summary>
                <div className={css.readBody}>
                  <MandateEvidence current={{ ...current, evidence: linked.evidence }} inline />
                </div>
              </details>
            ) : (
              <p className={css.note}>这条记录暂未关联到可展示的具体资料，无法核对其依据。</p>
            )}
            {linked.missing && (
              <p className={css.note}>部分引用资料缺失，当前仅显示已找到的内容。</p>
            )}
            <details className={css.meta}>
              <summary>执行与排查信息</summary>
              {conclusion && version}
              {conclusion && deliveryStatus}
              <p>原始判断：{d.detail || '未记录'}</p>
              {!conclusion && linked.result?.summary && <p>执行说明：{linked.result.summary}</p>}
              <p>复核编号：{d.decision_id}</p>
              <p>依据引用：{d.evidence_ref || '未提供'}</p>
            </details>
          </article>
        )
      })}
      {current.source_check && current.source_check.status !== 'ok' && (
        <p className={css.note}>最近资料检查：{sourceReason(current.source_check.detail)}</p>
      )}
    </section>
  )
}
