import { Button, IconCloseOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useText } from './i18n/useText.js'
import controls from './shared/Controls.module.css'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import css from './Business.module.css'

/** Only newly rendered form feedback should scroll. Historical errors in
 * records must stay in place when opening a long detail view. */
export function revealDialogAlert(alert: HTMLElement | null) {
  if (alert?.closest('dialog[open]')) alert.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

/** Native dialog owns focus trapping and returns focus to the invoking control. */
export function DetailPanel({
  title,
  titleContent,
  close,
  returnTo,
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
  returnTo?: string
  children: ReactNode
  footer?: ReactNode
  compact?: boolean
  stableHeight?: boolean | 'tall'
  deferReminders?: boolean
  selectionContext?: string
}) {
  const t = useText()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const parent = trigger?.closest<HTMLDialogElement>('dialog[open]')
    dialog?.showModal()
    return () => {
      dialog?.close()
      queueMicrotask(() => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true })
        // The action can remove its own trigger, e.g. deleting a related strategy.
        if (parent?.open && document.activeElement === document.body)
          parent
            .querySelector<HTMLElement>(':scope > header > button')
            ?.focus({ preventScroll: true })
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
      onKeyDown={(e) => {
        // Keep DSH's document-level settings shortcuts out of the native modal.
        // Leave the default action to the browser and the innermost picker.
        if (e.key === 'Escape' || e.key === 'Tab') e.stopPropagation()
        if (e.key === 'Escape' && e.repeat) e.preventDefault()
      }}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      <header>
        <h2>{titleContent ?? title}</h2>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={close}
          aria-label={
            returnTo ? t('common.returnTo', { title: returnTo }) : t('common.closeLabel', { title })
          }
        >
          {returnTo ? t('common.back') : <IconCloseOutlineRegular size={16} />}
        </Button>
      </header>
      <div className={css.dialogBody} data-detail-body>
        {children}
      </div>
      {footer && <footer className={css.dialogFooter}>{footer}</footer>}
    </dialog>
  )
}
