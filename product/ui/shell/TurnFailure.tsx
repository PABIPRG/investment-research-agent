import { useText } from '../i18n/useText.js'
import { canFoldProcess, failureCopy } from './failure-model.js'
import css from './TurnFailure.module.css'
export interface FailureNode {
  code?: string
  message?: string
}
export function TurnFailure({ node }: { node: { data: FailureNode } }) {
  const t = useText()
  const failure = node.data
  const copy = failureCopy(failure.code, t)
  return (
    <section className={css.failure} data-huohuo-failure role="status" aria-label={copy.title}>
      <strong>{copy.title}</strong>
      <p>{copy.detail}</p>
      {copy.configure && (
        <details className={css.guide}>
          <summary>{t('failure.configure')}</summary>
          <ol>
            <li>{t('failure.stepSettings')}</li>
            <li>{t('failure.stepModel')}</li>
            <li>{t('failure.stepRetry')}</li>
          </ol>
          <p>{t('failure.keyPrivacy')}</p>
        </details>
      )}
      {(failure.code || failure.message) && (
        <details className={css.technical}>
          <summary>{t('failure.details')}</summary>
          {failure.code && <code>{failure.code}</code>}
          {failure.message && <pre>{failure.message}</pre>}
        </details>
      )}
    </section>
  )
}
interface TurnProcessProps {
  node: {
    location?: { turn?: { status?: string; end?: { data?: { reason?: { kind?: string } } } } }
  }
  turnProcess: {
    hasContent: boolean
    foldable: boolean
    open: boolean
    setOpen(open: boolean): void
    spec: { toolCallCount: number; subagentCount: number }
  }
}
/** Keep the native disclosure owner; don't show an empty second failure heading. */
export function TurnProcess({ node, turnProcess }: TurnProcessProps) {
  const t = useText()
  if (!turnProcess?.hasContent) return null
  const turn = node.location?.turn
  if (turn?.status !== 'closed') return null
  const label = `${t('process.title')}${turnProcess.spec.toolCallCount ? t('process.calls', { count: turnProcess.spec.toolCallCount }) : ''}`
  if (!canFoldProcess(turnProcess.foldable, turn.end?.data?.reason?.kind))
    return <small data-turn-process>{label}</small>
  return (
    <button
      className={css.process}
      data-turn-process
      aria-expanded={turnProcess.open}
      onClick={() => turnProcess.setOpen(!turnProcess.open)}
    >
      {label} {turnProcess.open ? '收起' : '展开'}
    </button>
  )
}
