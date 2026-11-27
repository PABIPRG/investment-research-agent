import { useEffect, useMemo, useRef, useState } from 'react'
import { time } from '../model.js'
import { readFailure, readReport, type ReadFailure } from './read-failure.js'
import css from './ReadState.module.css'
export function ReadFeedback({
  error,
  notice,
  failure,
  subject = '页面内容',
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
    ? `${subject}暂时没能${hasData ? '更新' : '加载出来'}`
    : issue.title
  const description =
    issue.kind === 'access'
      ? '请重新登录后再试。'
      : hasData
        ? '你可以先看上次的内容，也可以再试一次。'
        : issue.kind === 'missing' || issue.kind === 'oversized'
          ? '你可以先看看其他记录。'
          : '稍后再试一次，或先看看其他页面。'
  return (
    <section className={css.failure} aria-label={`${subject}读取提示`}>
      <div className={css.summary}>
        <div role="alert">
          <strong>{title}</strong>
          <p>
            {retriedAt ? `最近一次尝试（${time(retriedAt)}）仍未成功。` : ''}
            {description}
          </p>
        </div>
        {retry && (
          <button type="button" onClick={retry} disabled={retrying} aria-busy={retrying}>
            {retrying ? '正在重试…' : '再试一次'}
          </button>
        )}
      </div>
      <details>
        <summary>需要帮助？</summary>
        <p>{issue.steps}</p>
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
          复制问题信息
        </button>
        {copy && (
          <p className={css.copy} role="status">
            {copy === 'copied'
              ? '已复制，反馈问题时粘贴即可。'
              : '请长按或选中下面的文字，手动复制。'}
          </p>
        )}
        {copy === 'manual' && <textarea aria-label="问题信息" readOnly value={report} rows={5} />}
      </details>
    </section>
  )
}
