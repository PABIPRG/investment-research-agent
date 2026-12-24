import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState } from 'react'
import { AgreementPanel } from '../data-sources/AgreementPanel.js'
import { FailureRecovery } from './FailureRecovery.js'
import { time } from '../model.js'
import { sourceProblem } from './model.js'
import { MandateStatus } from './MandateStatus.js'
import { detailProgress, detailScope, type RecoveryCommand } from './detail-model.js'
import { mandateHooks, nextTrigger } from './triggers.js'
import { AgreementForm } from './AgreementForm.js'
import { InfoTip } from '../shared/InfoTip.js'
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
  const [sources, setSources] = useState<string>()
  useEffect(() => setSources(undefined), [model.current?.mandate.mandate_id])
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
  const problem = sourceProblem(current)
  const state = current.mandate.status
  const hooks = mandateHooks(current)
  const hookTip = hooks.length
    ? `${hooks.map((h) => `${h.label}：${h.description}`).join('；')}。暂停或结束后不再继续跟进。`
    : '暂未接入自动跟进，已保存的委托和研究记录仍保留。暂停或结束后不再继续跟进。'
  const next =
    state === 'pending_requirements'
      ? '补充完整后才能继续跟进'
      : ['paused', 'ended'].includes(state) || current.monitoring?.status
        ? nextTrigger(current)
        : current.position_risk?.reason
          ? progress.risk!.detail
          : progress.retryBaseline
            ? '需先完成一次首次研究；成功后，再按保存的条件继续跟进。'
            : nextTrigger(current)
  return (
    <div className={css.tabStack}>
      <section className={css.heroCard} aria-label="已保存的委托约定">
        <div className={css.heading}>
          <div>
            <div className={css.pillRow}>
              <span className={css.metaPill}>第 {current.mandate.current_revision} 版约定</span>
              <MandateStatus
                state={state === 'paused' ? state : (current.monitoring?.status ?? state)}
              />
              {current.revision.scope.metric && (
                <span className={css.metaPill}>指标：{current.revision.scope.metric}</span>
              )}
              {current.revision.scope.period &&
                !['pre', 'post'].includes(current.revision.scope.period) && (
                  <span className={css.metaPill}>
                    报告期：
                    {current.revision.scope.period.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')}
                  </span>
                )}
            </div>
            <h3 ref={model.heading} tabIndex={-1}>
              {detailScope(current)}
            </h3>
          </div>
        </div>
        <div className={css.ruleBox}>
          <div className={css.ruleHead}>
            <span className={css.ruleLabel}>执行与联系规则</span>
            <a className={css.ruleLink} href="/#huohuo-view=notifications">
              管理提醒方式 →
            </a>
          </div>
          <p className={css.rule}>
            {current.contact_rule_description || '执行与联系安排请核对原始约定。'}
          </p>
        </div>
        {current.source_agreement && (
          <>
            <div className={css.pillRow}>
              <Button
                variant="outline"
                size="sm"
                disabled={disabled || model.editing}
                onClick={() => setSources(current.source_agreement!.key)}
              >
                {current.source_agreement.status === 'waiting_for_binding'
                  ? '选择资料源'
                  : '查看来源约定'}
              </Button>
              <small>
                {current.monitoring.status
                  ? current.monitoring.detail
                  : '来源约定第 ' + current.source_agreement.version + ' 版'}
              </small>
            </div>
            {current.t_trade?.watches?.map((watch) => (
              <div key={watch.watch_id} className={css.ruleBox}>
                <strong>低吸后做T观察 · 上涨 {watch.surge_percent}%</strong>
                <p>
                  {watch.status === 'armed'
                    ? '正在观察'
                    : watch.status === 'triggered'
                      ? '已达到观察线，投递情况请查看提醒记录'
                      : watch.status === 'expired'
                        ? '观察窗口已结束'
                        : watch.status === 'cancelled'
                          ? '本次观察已取消'
                          : watch.detail || '本次观察未启动'}
                  {watch.window_end && ' · 截至 ' + time(watch.window_end)}
                </p>
                {watch.mandate_id &&
                  ['waiting_for_binding', 'armed', 'blocked'].includes(watch.status) && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled || model.editing}
                      onClick={() => setSources('mandate/' + watch.mandate_id)}
                    >
                      {watch.status === 'waiting_for_binding'
                        ? '为本次观察选择资料源'
                        : '查看观察来源'}
                    </Button>
                  )}
              </div>
            ))}
            {sources && (
              <AgreementPanel
                key={sources}
                target={sources}
                close={() => setSources(undefined)}
                saved={() => model.setRefresh((n) => n + 1)}
              />
            )}
          </>
        )}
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
          <section
            className={css.progressCard}
            data-tone={state === 'pending_requirements' ? 'warn' : 'accent'}
            aria-label="当前约定的最近进展"
          >
            <div className={css.sectionHead}>
              <h3>最近进展</h3>
              {progress.latest && (
                <span className={css.metaPill}>
                  {progress.monitoring ? '上次执行' : '更新于'} {time(progress.latest.updated_at)}
                </span>
              )}
            </div>
            <p className={css.progressTitle}>
              {state === 'pending_requirements' ? '需要补充研究范围' : progress.title}
            </p>
            <p className={css.bodyText}>
              {state === 'pending_requirements'
                ? '请先核对已保存的研究范围和联系约定。'
                : progress.detail}
            </p>
            {progress.risk && (
              <p className={css.note}>
                持仓风险约定：{progress.risk.title}。{progress.risk.detail}
              </p>
            )}
            {progress.previous && (
              <p className={css.note}>
                最近历史执行：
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
            {problem && (
              <details className={css.disclosure}>
                <summary>最近资料检查需要核对</summary>
                <p className={css.fullText}>{problem}</p>
              </details>
            )}
            {model.error && (
              <p role="status" className={css.note}>
                详情暂未刷新，以上为最近读取的记录。操作在刷新成功后恢复。
              </p>
            )}
          </section>
          <FailureRecovery model={model} disabled={disabled} recover={recover} />
          <section className={css.sectionCard} aria-label="后续安排">
            <div className={css.sectionHead}>
              <h3 className={css.inlineHead}>
                接下来
                <InfoTip label="什么时候会继续跟进" text={hookTip} align="start" placement="top" />
              </h3>
              {hooks.length > 0 && (
                <span className={css.metaPill}>{hooks.map((h) => h.label).join(' · ')}</span>
              )}
            </div>
            <p className={css.bodyText}>{next}</p>
          </section>
        </>
      )}
    </div>
  )
}
