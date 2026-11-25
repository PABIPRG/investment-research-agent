import { useEffect, useRef } from 'react'
import { FailureRecovery } from './FailureRecovery.js'
import { time } from '../model.js'
import { statuses, sourceReason } from './model.js'
import { detailProgress, detailScope, type RecoveryCommand } from './detail-model.js'
import { nextTrigger } from './triggers.js'
import { TriggerSummary } from './TriggerFilter.js'
import { AgreementForm } from './AgreementForm.js'
import type { MandateController } from './useMandates.js'
import css from './Detail.module.css'
export function MandateOverview({
  model,
  disabled,
  recover,
}: {
  model: MandateController
  disabled: boolean
  recover: (command: RecoveryCommand) => void
}) {
  const editRegion = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!model.editing) return
    editRegion.current?.scrollIntoView({ block: 'start' })
    editRegion.current
      ?.querySelector<HTMLElement>(
        'textarea:not(:disabled),input:not(:disabled),select:not(:disabled)',
      )
      ?.focus({ preventScroll: true })
  }, [model.editing])
  const current = model.current!
  const progress = detailProgress(current)
  const state = current.mandate.status
  const next =
    state === 'pending_requirements'
      ? '补充完整后才能继续跟进'
      : ['paused', 'ended'].includes(state)
        ? nextTrigger(current)
        : current.position_risk?.reason
          ? progress.risk!.detail
          : progress.retryBaseline
            ? '先重新建立研究基准；成功后，再按保存的条件继续跟进。'
            : nextTrigger(current)
  return (
    <>
      <section className={css.agreement} aria-label="已保存的委托约定">
        <div className={css.heading}>
          <div>
            <p className={css.eyebrow}>已保存的约定 · 第 {current.mandate.current_revision} 版</p>
            <h3 ref={model.heading} tabIndex={-1}>
              {detailScope(current)}
            </h3>
          </div>
          <span className={css.status}>{statuses[state] || '状态待核对'}</span>
        </div>
        {(current.revision.scope.metric ||
          (current.revision.scope.period &&
            !['pre', 'post'].includes(current.revision.scope.period))) && (
          <p className={css.note}>
            {current.revision.scope.metric && `关注指标：${current.revision.scope.metric}`}
            {current.revision.scope.metric && current.revision.scope.period && ' · '}
            {current.revision.scope.period &&
              !['pre', 'post'].includes(current.revision.scope.period) &&
              `报告期：${current.revision.scope.period.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')}`}
          </p>
        )}
        <p className={css.eyebrow}>执行与联系</p>
        <p className={css.rule}>
          {current.contact_rule_description || '执行与联系安排请核对原始约定。'}
        </p>
        <p className={css.note}>
          提醒使用全局设置 · <a href="/#huohuo-view=notifications">查看提醒方式</a>
        </p>
        <details className={`${css.disclosure} ${css.original}`}>
          <summary>你交代的完整内容</summary>
          <div className={css.fullText}>
            <p>{current.revision.goal}</p>
            {current.revision.basis.contact_note &&
              current.revision.basis.contact_note !== current.revision.goal && (
                <>
                  <strong>补充约定</strong>
                  <p>{current.revision.basis.contact_note}</p>
                </>
              )}
          </div>
        </details>
        {model.editing && (
          <div className={css.edit} ref={editRegion}>
            <h3>修改当前约定</h3>
            <AgreementForm model={model} externalActions />
          </div>
        )}
        {model.feedback && <p role="status">{model.feedback}</p>}
      </section>
      {!model.editing && (
        <>
          <section className={css.progress} aria-label="当前约定的最近进展">
            <p className={css.eyebrow}>最近进展 · 当前约定</p>
            <h3>{state === 'pending_requirements' ? '需要补充研究范围' : progress.title}</h3>
            <p>
              {state === 'pending_requirements'
                ? '请先核对已保存的研究范围和联系约定。'
                : progress.detail}
            </p>
            {progress.risk && (
              <p className={css.note}>
                持仓风险约定：{progress.risk.title}。{progress.risk.detail}
              </p>
            )}
            {progress.latest && (
              <p className={css.note}>记录更新于 {time(progress.latest.updated_at)}</p>
            )}
            {progress.previous && (
              <p className={css.note}>
                最近的历史执行：
                {progress.previous.mandate_revision
                  ? `第 ${progress.previous.mandate_revision} 版约定`
                  : '约定版本未记录'}{' '}
                · {time(progress.previous.updated_at)}
              </p>
            )}
            {progress.latest?.result &&
              (progress.latest.result.error || progress.latest.result.summary) && (
                <details className={css.disclosure}>
                  <summary>
                    {progress.latest.status === 'succeeded'
                      ? '查看保存的研究摘要'
                      : '查看这次执行的完整说明'}
                  </summary>
                  <p className={css.fullText}>
                    {progress.latest.result.error || progress.latest.result.summary}
                  </p>
                </details>
              )}
            {current.source_check && current.source_check.status !== 'ok' && (
              <details className={css.disclosure}>
                <summary>最近资料检查需要核对</summary>
                <p className={css.fullText}>{sourceReason(current.source_check.detail)}</p>
              </details>
            )}
            {model.error && (
              <p role="status" className={css.note}>
                详情暂未刷新，以上为最近读取的记录。操作在刷新成功后恢复。
              </p>
            )}
          </section>
          <FailureRecovery model={model} disabled={disabled} recover={recover} />
          <section className={css.next} aria-label="后续安排">
            <h3>接下来</h3>
            <p>{next}</p>
            {state === 'tracking' && (
              <p className={css.note}>这是后续跟进安排，不代表本次研究已完成或提醒已送达。</p>
            )}
            {current.execution_mode === 'program_price' && (
              <p className={css.note}>价格条件由程序核对，不额外调用研究模型。</p>
            )}
            <details className={css.disclosure}>
              <summary>查看具体跟进条件</summary>
              <TriggerSummary item={current} />
            </details>
          </section>
        </>
      )}
    </>
  )
}
