import { parseProductLink } from '../navigation.js'
import { AskMandate } from '../references/AskMandate.js'
import { useEffect, useRef, useState } from 'react'
import { ViewSwitch } from '../shared/ViewSwitch.js'
import { DetailPanel } from '../DetailPanel.js'
import { EntityTypeMark } from '../entities/EntityTypeMark.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import css from '../Query.module.css'
import { mandateName } from '../business-model.js'
import { mandateCode } from './model.js'
import { sameRecovery, type RecoveryCommand } from './detail-model.js'
import { MandateOverview } from './MandateOverview.js'
import { MandateDetailSections } from './MandateDetailSections.js'
import detail from './Detail.module.css'
import { semanticCondition } from './contact-rule.js'
import type { MandateController } from './useMandates.js'
export function MandateDetail({ model }: { model: MandateController }) {
  const [confirm, setConfirm] = useState<'pause' | 'end' | RecoveryCommand>()
  const [section, setSection] = useState('overview')
  const confirmation = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement>()
  useEffect(() => {
    if (confirm) {
      returnFocus.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : undefined
      confirmation.current?.querySelector<HTMLButtonElement>('button')?.focus()
    } else {
      if (returnFocus.current?.isConnected) returnFocus.current.focus()
      returnFocus.current = undefined
    }
  }, [confirm])
  const {
    current,
    busy,
    loading,
    error,
    editing,
    setEditing,
    setGoal,
    setNote,
    setReminder,
    setReminderTime,
    command,
  } = model
  useEffect(() => {
    setConfirm(undefined)
    setSection(
      model.returnExecution ? 'research' : model.returnDecision ? 'notifications' : 'overview',
    )
  }, [current?.mandate.mandate_id, model.returnExecution, model.returnDecision])
  useEffect(() => {
    if (
      (section === 'research' && model.returnExecution) ||
      (section === 'notifications' && model.returnDecision)
    )
      model.locateReturn()
  }, [section, model.returnExecution, model.returnDecision, model.locateReturn])
  if (!current) return null
  const needsSource =
    !!current.source_agreement?.version && current.source_agreement.status !== 'ready'
  const recovering = typeof confirm === 'object'
  const changed = recovering && !sameRecovery(current, confirm)
  const name = mandateName(current),
    code = mandateCode(current)
  const subject = code && /^\d{6}$/.test(code) && name !== code ? `${name}（${code}）` : name
  const edit = () => {
    setSection('overview')
    setGoal(current.revision.goal)
    setNote(current.revision.basis.contact_note || '')
    setReminder(!!current.revision.contact_policy?.reminder_time)
    setReminderTime(current.revision.contact_policy?.reminder_time || '09:00')
    model.setOperation(current.revision.scope.operation)
    model.setBriefPeriod(current.revision.scope.period === 'pre' ? 'pre' : 'post')
    model.setContactRule(
      current.effective_rule ||
        (current.revision.contact_policy?.reminder_time
          ? {
              mode: 'due_reminder',
              time: current.revision.contact_policy.reminder_time,
              trading_days_only: false,
            }
          : { mode: 'condition', condition: semanticCondition }),
    )
    setEditing(true)
  }
  const disabled = busy || loading || !!error || current.mandate.status === 'ended'
  return (
    <DetailPanel
      deferReminders
      stableHeight
      title={`${subject} · 委托详情`}
      titleContent={
        current.revision.basis?.entity_confirmation?.entity_type_code ? (
          <EntityTypeMark code={current.revision.basis.entity_confirmation.entity_type_code}>
            {subject} · 委托详情
          </EntityTypeMark>
        ) : undefined
      }
      selectionContext={serializeEntityContext({
        kind: 'mandate',
        id: current.mandate.mandate_id,
        name,
        revision: current.mandate.current_revision,
        status: current.mandate.status,
        code,
      })}
      close={() => {
        if (!busy) {
          model.setSelected(undefined)
          sessionStorage.removeItem('huohuo-return')
          if (parseProductLink(location.hash)?.mandate === current.mandate.mandate_id)
            history.replaceState(history.state, '', location.pathname + location.search)
        }
      }}
      footer={
        editing ? (
          <div className={detail.footer} aria-label="修改约定操作">
            <span className={detail.note}>保存后产生新版约定</span>
            <div className={detail.management}>
              <button type="button" disabled={busy} onClick={() => setEditing(false)}>
                取消修改
              </button>
              <button
                type="submit"
                form="huohuo-mandate-agreement"
                data-variant="primary"
                disabled={busy || loading || !!error || !model.ruleReady}
              >
                确认保存
              </button>
            </div>
          </div>
        ) : (
          <div className={detail.footer} aria-label="委托操作">
            <div className={detail.primaryActions}>
              <AskMandate
                mandate={current.mandate.mandate_id}
                label="问火火"
                disabled={busy || loading || !!error || !!confirm}
              />
              <button data-variant={undefined} disabled={disabled || !!confirm} onClick={edit}>
                修改约定
              </button>
            </div>
            <div className={detail.management}>
              {current.mandate.status === 'paused' ? (
                <button
                  disabled={disabled || !!confirm || needsSource}
                  onClick={() => void command('resume')}
                >
                  {needsSource ? '需先确认资料源' : '恢复委托'}
                </button>
              ) : (
                <button disabled={disabled || !!confirm} onClick={() => setConfirm('pause')}>
                  暂停委托
                </button>
              )}
              <button
                data-variant="danger"
                disabled={disabled || !!confirm}
                onClick={() => setConfirm('end')}
              >
                结束委托
              </button>
            </div>
            {confirm && (
              <div
                className={detail.confirm}
                ref={confirmation}
                role="group"
                aria-label="确认委托操作"
              >
                <strong>
                  {recovering
                    ? '确认重新执行这次研究？'
                    : confirm === 'end'
                      ? '确认结束这项委托？'
                      : '确认暂停这项委托？'}
                </strong>
                <p role={changed ? 'status' : undefined}>
                  {changed
                    ? '委托或失败记录已更新。请取消，核对最新记录后重新确认。'
                    : recovering
                      ? '将重新发起一次研究（可能消耗模型额度）。补做会使用当前最新资料，不会补造当时的数据，原失败记录也会保留。'
                      : confirm === 'end'
                        ? '结束后不可恢复，已保存记录和证据仍保留。'
                        : '暂停后不再发起新研究或发送新提醒；已发出的提醒无法撤回。'}
                </p>
                <div className={detail.management}>
                  <button
                    data-variant={confirm === 'end' ? 'danger' : 'primary'}
                    disabled={busy || changed}
                    onClick={() => {
                      void command(confirm)
                      setConfirm(undefined)
                    }}
                  >
                    确认{recovering ? '执行' : confirm === 'end' ? '结束' : '暂停'}
                  </button>
                  <button disabled={busy} onClick={() => setConfirm(undefined)}>
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      }
    >
      <section className={css.detail}>
        <ViewSwitch
          label="委托详情分区"
          className={detail.tabs}
          value={section}
          disabled={editing || busy || !!confirm}
          options={{
            overview: '概览',
            research: (
              <>
                研究记录<small>{current.counts?.research ?? current.executions.length}</small>
              </>
            ),
            notifications: (
              <>
                提醒记录
                <small>{current.counts?.notifications ?? (current.decisions?.length || 0)}</small>
              </>
            ),
            evidence: (
              <>
                参考资料<small>{current.counts?.evidence ?? current.evidence.length}</small>
              </>
            ),
          }}
          onChange={(key, button) => {
            setSection(key)
            button
              .closest('dialog')
              ?.querySelector<HTMLElement>('[data-detail-body]')
              ?.scrollTo({ top: 0 })
          }}
        />
        {section === 'overview' ? (
          <MandateOverview model={model} disabled={disabled || !!confirm} recover={setConfirm} />
        ) : (
          <MandateDetailSections section={section} model={model} />
        )}
      </section>
    </DetailPanel>
  )
}
