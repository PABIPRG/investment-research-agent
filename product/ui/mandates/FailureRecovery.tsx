import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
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
      <strong>{handling.reason}</strong>
      <p>{handling.impact}</p>
      <p>{handling.next_step.replace('按现有有效 Hook 继续检查', '按已保存的约定继续检查')}</p>
      <div className={css.management}>
        <AskMandate
          mandate={current.mandate.mandate_id}
          execution={handling.execution_id}
          tone="secondary"
          disabled={disabled}
        />
        {target && (
          <Button variant="primary" disabled={disabled} onClick={() => recover(target)}>
            {target.action === 'retry_baseline' ? '重新建立研究基准' : '按当前资料补做一次'}
          </Button>
        )}
      </div>
    </section>
  )
}
