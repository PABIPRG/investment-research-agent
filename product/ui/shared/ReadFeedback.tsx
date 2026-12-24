import { useText } from '../i18n/useText.js'
import { useEffect, useMemo, useRef, useState } from 'react'
import { time } from '../model.js'
import { readFailure, readReport, type ReadFailure } from './read-failure.js'
import css from './ReadState.module.css'
export function ReadFeedback({
  error,
  notice,
  failure,
  subject,
  hasData = false,
  at,
  retry,
  retrying = false,
}: {
  error?: string
  notice?: string
  failure?: ReadFailure
  subject?: string
  hasData?: boolean
  at?: number
  retry?: () => void
  retrying?: boolean
}) {
  const t = useText()
  subject ??= t('read.page')
  const [copy, setCopy] = useState<'copied' | 'manual' | ''>('')
  const [retriedAt, setRetriedAt] = useState<number>()
  const wasRetrying = useRef(retrying)
  useEffect(() => setCopy(''), [error, failure])
  useEffect(() => {
    if (!error) setRetriedAt(undefined)
    else if (wasRetrying.current && !retrying) setRetriedAt(Date.now() / 1000)
    wasRetrying.current = retrying
  }, [retrying, error])
  const report = useMemo(
    () => readReport(failure || readFailure(error), subject, at),
    [failure, error, subject, at],
  )
  if (!error)
    return notice ? (
      <div className={css.notice} role="status">
        {notice}
      </div>
    ) : null
  const issue = failure || readFailure(error)
  const title = ['response', 'unknown', 'service'].includes(issue.kind)
    ? t(hasData ? 'read.refreshFailed' : 'read.failed', { subject })
    : t(`read.${issue.kind}.title`)
  const description =
    issue.kind === 'access'
      ? t('read.login')
      : hasData
        ? t('read.cached')
        : issue.kind === 'missing' || issue.kind === 'oversized'
          ? t('read.otherRecords')
          : t('read.later')
  return (
    <section className={css.failure} aria-label={t('read.label', { subject })}>
      <div className={css.summary}>
        <div role="alert">
          <strong>{title}</strong>
          <p>
            {retriedAt ? t('read.lastTry', { time: time(retriedAt) }) : ''}
            {description}
          </p>
        </div>
        {retry && (
          <button type="button" onClick={retry} disabled={retrying} aria-busy={retrying}>
            {retrying ? t('read.retrying') : t('common.retry')}
          </button>
        )}
      </div>
      <details>
        <summary>{t('read.help')}</summary>
        <p>{t(`read.${issue.kind}.steps`)}</p>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(report)
              setCopy('copied')
            } catch {
              setCopy('manual')
            }
          }}
        >
          {t('read.copy')}
        </button>
        {copy && (
          <p className={css.copy} role="status">
            {copy === 'copied' ? t('read.copied') : t('read.manual')}
          </p>
        )}
        {copy === 'manual' && (
          <textarea aria-label={t('read.report')} readOnly value={report} rows={5} />
        )}
      </details>
    </section>
  )
}
