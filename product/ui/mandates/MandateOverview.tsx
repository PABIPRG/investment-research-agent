import {
  Button,
  IconClockOutlineRegular,
  IconDataOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AgreementPanel } from '../data-sources/AgreementPanel.js'
import { time } from '../model.js'
import { InfoTip } from '../shared/InfoTip.js'
import { AgreementForm } from './AgreementForm.js'
import { detailProgress, type RecoveryCommand } from './detail-model.js'
import { FailureRecovery } from './FailureRecovery.js'
import { MandateStatus } from './MandateStatus.js'
import { currentFailure, mandateSituation } from './situation.js'
import { mandateTerms } from './terms.js'
import { mandateHooks, nextTrigger } from './triggers.js'
import type { MandateController } from './useMandates.js'
import css from './Detail.module.css'

function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  )
}

export function MandateOverview({
  model,
  disabled,
  recover,
  edit,
}: {
  model: MandateController
  disabled: boolean
  recover: (command: RecoveryCommand) => void
  edit: () => void
}) {
  const editRegion = useRef<HTMLDivElement>(null)
  const [sources, setSources] = useState<string>()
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
  const { mandate, revision, source_agreement: agreement } = current
  const state = mandate.status
  const { scope, basis } = revision
  const progress = detailProgress(current)
  const situation = mandateSituation(current, progress)
  const StatusIcon = situation.sourceAction ? IconDataOutlineRegular : IconClockOutlineRegular
  const terms = mandateTerms(current)
  const failure = currentFailure(current)
  const hooks = mandateHooks(current)
  const hookTip = hooks.map((h) => h.label + '，' + h.description).join(' ')
  const last = progress.latest
  const scheduled = !!terms.schedule
  const next =
    scheduled && state === 'tracking' && !current.monitoring?.status
      ? nextTrigger(current)
      : undefined
  const timing =
    terms.schedule ||
    terms.cadence ||
    (current.monitoring?.enabled && current.monitoring.detail
      ? current.monitoring.detail.split('；')[0]
      : undefined) ||
    (hooks.length ? hooks.map((h) => h.label).join('、') : undefined)
  const feedback = model.feedback && (
    <p role="status" className={css.feedback}>
      {model.feedback}
    </p>
  )
  if (model.editing)
    return (
      <div className={css.edit} ref={editRegion}>
        <h3>修改当前约定</h3>
        <AgreementForm model={model} externalActions />
        {feedback}
      </div>
    )
  return (
    <div className={css.tabStack}>
      <section aria-label="当前约定的最近进展" className={css.progress}>
        <h3 ref={model.heading} tabIndex={-1}>
          {state === 'pending_requirements' ? (
            <MandateStatus state={state} />
          ) : (
            <>
              <StatusIcon size={16} className={css.clock} />
              {situation.title}
            </>
          )}
        </h3>
        {situation.detail && <p>{situation.detail}</p>}
        {next && next !== situation.title && <p>下次安排 · {next}</p>}
        {last && <p className={css.note}>上次更新 · {time(last.updated_at)}</p>}
        {situation.sourceAction && agreement && (
          <Button variant="primary" disabled={disabled} onClick={() => setSources(agreement.key)}>
            {situation.sourceAction}
          </Button>
        )}
        {state === 'pending_requirements' && (
          <Button variant="primary" disabled={disabled} onClick={edit}>
            补充约定
          </Button>
        )}
      </section>
      {failure &&
        (situation.showFailure ? (
          <FailureRecovery model={model} disabled={disabled} recover={recover} />
        ) : (
          <details className={css.disclosure}>
            <summary>查看上次未完成的原因</summary>
            <FailureRecovery model={model} disabled={disabled} recover={recover} />
          </details>
        ))}
      {feedback}
      <section aria-label="已保存的委托约定">
        <dl className={css.facts}>
          {current.execution_mode !== 'program_price' && (
            <Fact
              label={revision.contact_policy?.mode === 'due_reminder' ? '提醒内容' : '研究内容'}
            >
              <span className={css.preview} title={revision.goal}>
                {revision.goal}
              </span>
            </Fact>
          )}
          {scope.metric && <Fact label="指标">{scope.metric}</Fact>}
          {scope.period && !['pre', 'post'].includes(scope.period) && (
            <Fact label="报告期">
              {scope.period.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')}
            </Fact>
          )}
          {terms.condition && (
            <Fact label="提醒条件">
              <strong>{terms.condition}</strong>
            </Fact>
          )}
          {current.position_risk && Number.isFinite(current.position_risk.basis_cost) && (
            <Fact label="设置时成本">{current.position_risk.basis_cost} 元</Fact>
          )}
          {timing && (
            <Fact
              label={
                <>
                  {scheduled ? terms.scheduleLabel : terms.cadence ? '检查频率' : '跟进方式'}
                  {hookTip && (
                    <InfoTip
                      label="什么时候会继续跟进"
                      text={hookTip}
                      align="start"
                      placement="top"
                    />
                  )}
                </>
              }
            >
              {timing}
            </Fact>
          )}
          {terms.repeat && <Fact label="提醒时机">{terms.repeat}</Fact>}
          <Fact label="提醒方式">
            {terms.delivery}
            {(!disabled || state === 'ended') && (
              <a className={css.link} aria-label="管理提醒方式" href="/#huohuo-view=notifications">
                管理
              </a>
            )}
          </Fact>
          {agreement && !situation.sourceAction && (
            <Fact label={terms.cadence ? '行情来源' : '资料来源'}>
              {state === 'ended' ? (
                '已结束'
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  className={css.link}
                  disabled={disabled}
                  onClick={() => setSources(agreement.key)}
                >
                  {agreement.status === 'waiting_for_binding'
                    ? '选择资料源'
                    : agreement.status === 'blocked'
                      ? '更换资料源'
                      : '查看或更换'}
                </Button>
              )}
            </Fact>
          )}
        </dl>
      </section>
      {current.t_trade?.watches?.map((watch) => (
        <section key={watch.watch_id} className={css.watch}>
          <strong>低吸后做 T 观察 · 上涨 {watch.surge_percent}%</strong>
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
                variant={
                  watch.status === 'waiting_for_binding' && !situation.sourceAction
                    ? 'primary'
                    : 'outline'
                }
                size="sm"
                disabled={disabled}
                onClick={() => setSources('mandate/' + watch.mandate_id)}
              >
                {watch.status === 'waiting_for_binding' ? '为本次观察选择资料源' : '查看观察来源'}
              </Button>
            )}
        </section>
      ))}
      <details className={css.disclosure}>
        <summary>查看委托原文与版本</summary>
        <div className={css.fullText}>
          <p>{revision.goal}</p>
          {basis.contact_note && basis.contact_note !== revision.goal && (
            <>
              <strong>补充约定</strong>
              <p>{basis.contact_note}</p>
            </>
          )}
          <p className={css.note}>
            委托第 {mandate.current_revision} 版
            {!!agreement?.version && ' · 资料源设置第 ' + agreement.version + ' 版'}
          </p>
        </div>
      </details>
      {last?.result && (last.result.error || last.result.summary) && (
        <details className={css.disclosure}>
          <summary>
            {last.status === 'succeeded' ? '查看上次结果' : '查看这次执行的完整说明'}
          </summary>
          <p className={css.fullText}>{last.result.error || last.result.summary}</p>
        </details>
      )}
      {sources && (
        <AgreementPanel
          key={sources}
          target={sources}
          close={() => setSources(undefined)}
          saved={() => model.setRefresh((n) => n + 1)}
        />
      )}
    </div>
  )
}
