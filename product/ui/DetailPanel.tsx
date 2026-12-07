import { useText } from './i18n/useText.js'
import controls from './shared/Controls.module.css'
import { useEffect, useRef, type ReactNode } from 'react'
import css from './Business.module.css'
/** Native dialog owns focus trapping and returns focus to the invoking control. */
export function DetailPanel({
  title,
  titleContent,
  close,
  children,
  compact = false,
  stableHeight = false,
  deferReminders = false,
  selectionContext,
  footer,
}: {
  title: string
  titleContent?: ReactNode
  close: () => void
  children: ReactNode
  footer?: ReactNode
  compact?: boolean
  stableHeight?: boolean
  deferReminders?: boolean
  selectionContext?: string
}) {
  const t = useText()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    dialog?.showModal()
    return () => {
      dialog?.close()
      queueMicrotask(() => {
        if (trigger?.isConnected) trigger.focus()
      })
    }
  }, [])
  return (
    <dialog
      ref={ref}
      className={`${css.dialog} ${controls.controls}`}
      data-compact={compact || undefined}
      data-stable-height={stableHeight || undefined}
      data-defer-reminders={deferReminders || undefined}
      data-huohuo-context={selectionContext}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <h2>{titleContent ?? title}</h2>
        <button type="button" onClick={close} aria-label={t('common.closeLabel', { title })}>
          {t('common.close')}
        </button>
      </header>
      <div className={css.dialogBody} data-detail-body>
        {children}
      </div>
      {footer && <footer className={css.dialogFooter}>{footer}</footer>}
    </dialog>
  )
}
