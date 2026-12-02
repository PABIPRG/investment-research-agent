import { parseProductLink } from '../navigation.js'
import { sourceName } from '../shared/evidence-display.js'
import { time } from '../model.js'
import { HistoryPage } from './HistoryPage.js'
import { AskMandate } from '../references/AskMandate.js'
import { useEffect, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { InvestmentContext } from '../InvestmentContext.js'
import css from '../Query.module.css'
import { mandateName } from '../business-model.js'
import { detailProgress, sameRecovery, type RecoveryCommand } from './detail-model.js'
import { MandateOverview } from './MandateOverview.js'
import detail from './Detail.module.css'
import { semanticCondition } from './ContactRuleEditor.js'
import { MandateDecisions } from './MandateDecisions.js'
import { ResearchHistory } from './ResearchHistory.js'
import { MandateEvidence } from './MandateEvidence.js'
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
  const state = detailProgress(current)
  const recovering = typeof confirm === 'object'
  const changed = recovering && !sameRecovery(current, confirm)
  const name = mandateName(current),
    code = current.revision.scope.entity_id.split(':').at(-1)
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
      title={`${subject} · 委托详情`}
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
                disabled={busy || loading || !!error}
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
                <button disabled={disabled || !!confirm} onClick={() => void command('resume')}>
                  恢复委托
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
                      ? '将创建新的执行；需要模型的研究可能产生调用。补做使用当前可用资料，不补造原时点数据；原失败记录保留。'
                      : confirm === 'end'
                        ? '结束后不可恢复，已保存记录和证据仍保留。'
                        : '暂停后阻止新的研究与发送资格，已有在途消息无法撤回。'}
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
        <nav className={detail.tabs} aria-label="委托详情分区">
          {[
            ['overview', '概览', undefined],
            ['research', '研究记录', current.counts?.research ?? current.executions.length],
            [
              'notifications',
              '提醒记录',
              current.counts?.notifications ?? (current.decisions?.length || 0),
            ],
            ['evidence', '参考资料', current.counts?.evidence ?? current.evidence.length],
          ].map(([key, label, count]) => (
            <button
              type="button"
              key={key}
              aria-pressed={section === key}
              disabled={editing || busy || !!confirm}
              onClick={(e) => {
                setSection(String(key))
                e.currentTarget
                  .closest('dialog')
                  ?.querySelector<HTMLElement>('[data-detail-body]')
                  ?.scrollTo({ top: 0 })
              }}
            >
              {label}
              {count !== undefined && <small>{count}</small>}
            </button>
          ))}
        </nav>
        {section === 'overview' ? (
          <MandateOverview model={model} disabled={disabled || !!confirm} recover={setConfirm} />
        ) : section === 'research' || section === 'notifications' ? null : (
          <p className={detail.note}>
            当前约定：第 {current.mandate.current_revision} 版 · 历史记录保留各自的约定版本。
          </p>
        )}
        {section === 'research' && (
          <section className={detail.history} aria-label="研究记录分区">
            <h3>每次研究的结果与依据</h3>
            <HistoryPage
              current={current}
              section="research"
              target={model.returnExecution}
              locate={model.locateReturn}
            >
              {(data) => <ResearchHistory current={data} returnExecution={model.returnExecution} />}
            </HistoryPage>
          </section>
        )}
        {section === 'notifications' && (
          <section className={detail.history} aria-label="提醒记录分区">
            <h3>本次变化与提醒结果</h3>
            <HistoryPage
              current={current}
              section="notifications"
              target={model.returnDecision}
              locate={model.locateReturn}
            >
              {(data) => <MandateDecisions current={data} returnDecision={model.returnDecision} />}
            </HistoryPage>
            <details>
              <summary>资料检查记录</summary>
              <HistoryPage current={current} section="sources">
                {(data) => (
                  <ul>
                    {data.sources?.map((row) => (
                      <li key={row.event_id}>
                        {sourceName(row.source)} · {time(row.observed_at)}
                      </li>
                    ))}
                  </ul>
                )}
              </HistoryPage>
            </details>
          </section>
        )}
        {section === 'evidence' && (
          <section className={detail.history} aria-label="参考资料分区">
            <h3>留存的参考资料</h3>
            <HistoryPage current={current} section="evidence">
              {(data) => <MandateEvidence current={data} />}
            </HistoryPage>
            <details>
              <summary>研究时参考的持仓与自选</summary>
              <HistoryPage current={current} section="facts">
                {(data) => (
                  <InvestmentContext
                    current={data}
                    updated={() => model.setRefresh((n) => n + 1)}
                  />
                )}
              </HistoryPage>
            </details>
          </section>
        )}
      </section>
    </DetailPanel>
  )
}
