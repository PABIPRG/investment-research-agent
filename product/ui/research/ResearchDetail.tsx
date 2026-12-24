import { useEffect, useRef } from 'react'
import { researchQuestion, securityName } from '../business-model.js'
import {
  eventNames,
  internalEvents,
  label,
  time,
  type BusinessEvent,
  type Evidence,
  type Execution,
} from '../model.js'
import css from '../Query.module.css'
import { EvidenceView } from './EvidenceView.js'
import { researchFinding } from '../shared/evidence-display.js'
import { Notice, State, useRead } from './Resource.js'
export function Detail({
  id,
  refresh,
  names,
}: {
  id: string
  refresh: number
  names: Record<string, string>
}) {
  const task = useRead<Execution>('execution', refresh, id)
  const events = useRead<BusinessEvent[]>('events', refresh, id)
  const evidence = useRead<Evidence[]>('evidence', refresh, id)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [id])
  return (
    <section className={css.detail} aria-labelledby="huohuo-detail-title">
      <h2 id="huohuo-detail-title" tabIndex={-1} ref={heading}>
        研究详情
      </h2>
      <Notice resource={task} subject="研究详情" compact />
      {task.data && (
        <>
          <div className={css.rowHeading}>
            <span className={css.note}>
              {securityName(
                task.data.scope.entity_id,
                names[task.data.scope.entity_id.split(':').at(-1)!],
                evidence.data?.find((e) => e.values?.name)?.values?.name,
              )}{' '}
              · {task.data.scope.entity_id.split(':').at(-1)}
            </span>
            <State value={task.data.status} />
          </div>
          <h3 className={css.question}>{researchQuestion(task.data.question)}</h3>
          <p className={css.note}>
            提交：{time(task.data.created_at)}
            <br />
            更新：{time(task.data.updated_at)}
          </p>
          <section className={css.section} aria-labelledby="huohuo-result-title">
            <h3 id="huohuo-result-title">研究结果</h3>
            {task.data.result?.review_note && (
              <p className={css.note}>{task.data.result.review_note}</p>
            )}
            {task.data.source_status === 'unavailable' ? (
              <p className={css.note}>资料源或使用范围已改变，当前不能查看这次研究结果。</p>
            ) : task.data.research_conclusion ? (
              <>
                <p className={css.summary}>{task.data.research_conclusion.title}</p>
                <p>{task.data.research_conclusion.body}</p>
              </>
            ) : task.data.result?.summary || task.data.result?.judgements?.notable_change ? (
              <>
                <p className={css.summary}>{researchFinding(task.data.result).title}</p>
                <p>{researchFinding(task.data.result).detail}</p>
              </>
            ) : task.data.result?.error ? (
              <p className={css.error}>
                本次研究没有完成，已获取的资料保留在下方。需要时可在对话中要求重试。
              </p>
            ) : (
              <p className={css.note}>
                {task.data.status === 'cancelled'
                  ? '这项研究已取消，未生成研究结果。'
                  : task.data.status === 'interrupted'
                    ? '执行已中断。可在对话中明确要求重试。'
                    : ['queued', 'running'].includes(task.data.status)
                      ? '研究进行中，完成后在这里显示结论。'
                      : '暂无已保存的研究结果。'}
              </p>
            )}
          </section>
          <details className={css.meta}>
            <summary>排查信息（可选）</summary>
            <p>研究编号：{task.data.execution_id}</p>
            <p>版本号：{task.data.revision}</p>
            {task.data.result?.error && <p>失败原文：{task.data.result.error}</p>}
          </details>
        </>
      )}
      <section className={css.section} aria-labelledby="huohuo-events-title">
        <h3 id="huohuo-events-title">执行进展</h3>

        <Notice
          resource={events}
          subject="执行进展"
          compact
          empty={events.data?.length === 0 ? '暂无执行事件。' : undefined}
        />
        <ol className={css.timeline}>
          {events.data
            ?.filter((event) => !internalEvents.has(event.kind))
            .map((event) => (
              <li key={event.seq}>
                <strong>{label(eventNames, event.kind, '其他进展')}</strong>
                <time>{time(event.created_at)}</time>
              </li>
            ))}
        </ol>
      </section>
      <section className={css.section} aria-labelledby="huohuo-evidence-title">
        <h3 id="huohuo-evidence-title">研究证据</h3>
        <Notice
          resource={evidence}
          subject="研究依据"
          compact
          empty={evidence.data?.length === 0 ? '尚无留存证据。' : undefined}
        />
        {evidence.data?.map((row) => (
          <EvidenceView
            key={row.evidence_id}
            row={row}
            current={
              !!task.data?.result?.evidence_ids?.includes(row.evidence_id) &&
              row.attempt_id === task.data.current_attempt
            }
          />
        ))}
      </section>
    </section>
  )
}
