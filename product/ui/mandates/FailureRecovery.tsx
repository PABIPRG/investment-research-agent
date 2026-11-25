import { AskMandate } from '../references/AskMandate.js'
import type { MandateController } from './useMandates.js'
import css from './Detail.module.css'
import { recoveryCommand, type RecoveryCommand } from './detail-model.js'
export function FailureRecovery({
  model,
  disabled,
  recover,
}: {
  model: MandateController
  disabled: boolean
  recover: (command: RecoveryCommand) => void
}) {
  const current = model.current!,
    handling = current.failure_handling
  if (!handling) return null
  const target = recoveryCommand(current)
  return (
    <section className={css.failure} aria-label="失败处理">
      <h3>{handling.reason}</h3>
      <p>{handling.impact}</p>
      <p>{handling.next_step}</p>
      <div className={css.management}>
        <AskMandate
          mandate={current.mandate.mandate_id}
          execution={handling.execution_id}
          disabled={disabled}
        />
        {target && (
          <button disabled={disabled} onClick={() => recover(target)}>
            {target.action === 'retry_baseline' ? '重新建立研究基准' : '按当前资料补做一次'}
          </button>
        )}
      </div>
      <p className={css.note}>问火火只准备问题，不会自动重试；重新执行需要你确认。</p>
    </section>
  )
}
