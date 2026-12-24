import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import type { RenameIssue } from '../history.js'
import { useText } from '../i18n/useText.js'
import css from './History.module.css'

/** Keep the draft outside the rows so a projection update or a layout switch cannot reset it. */
export function RenameSession({
  title,
  available,
  save,
  close,
}: {
  title: string
  available: boolean
  save: (draft: string) => Promise<RenameIssue | null>
  close: () => void
}) {
  const t = useText()
  const form = useId()
  const input = useRef<HTMLInputElement>(null)
  const composing = useRef(false)
  const [draft, setDraft] = useState(title)
  const [saving, setSaving] = useState(false)
  const [issue, setIssue] = useState<RenameIssue | null>(null)
  const blocked = saving || !available || !draft.trim()
  const error = available ? issue : 'history.renameUnavailable'
  useLayoutEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [])
  useLayoutEffect(() => {
    if (issue) input.current?.focus()
  }, [issue])
  const submit = async () => {
    if (blocked) return
    setSaving(true)
    setIssue(null)
    const problem = await save(draft)
    if (!problem) return close()
    setIssue(problem)
    setSaving(false)
  }
  return (
    <DetailPanel
      compact
      title={t('history.rename')}
      close={() => !saving && close()}
      footer={
        <div className={css.actions}>
          <Button variant="outline" disabled={saving} onClick={close}>
            {t('history.cancel')}
          </Button>
          <Button variant="primary" type="submit" form={form} disabled={blocked}>
            {t(saving ? 'history.saving' : 'history.save')}
          </Button>
        </div>
      }
    >
      <form
        id={form}
        aria-busy={saving}
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <input
          ref={input}
          aria-label={t('history.title')}
          aria-invalid={error === 'history.invalidTitle'}
          aria-describedby={error ? `${form}-error` : undefined}
          value={draft}
          readOnly={saving}
          autoComplete="off"
          enterKeyHint="done"
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => (composing.current = false)}
          onChange={(event) => {
            setDraft(event.target.value)
            setIssue(null)
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return
            event.stopPropagation()
            if (
              composing.current ||
              event.nativeEvent.isComposing ||
              event.keyCode === 229 ||
              event.repeat ||
              event.ctrlKey ||
              event.altKey ||
              event.shiftKey ||
              event.metaKey
            )
              event.preventDefault()
          }}
        />
        {error && (
          <p id={`${form}-error`} role="alert" className={css.error}>
            {t(error)}
          </p>
        )}
      </form>
    </DetailPanel>
  )
}
