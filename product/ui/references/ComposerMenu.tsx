import { useText } from '../i18n/useText.js'
import { parseMentions } from '../../mandate-reference.js'
import { parseSelectionMentions } from '../../selection-reference.js'
import { primeDraftReferences, sourceName } from './context.js'
import {
  notifySelectionDraftReady,
  primeSelectionReferences,
  selectionSourceName,
} from './selection-context.js'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useAnchoredPanel } from '../shared/useAnchoredPanel.js'
import type { ComposerMenuProps } from './types.js'
import { listenPicker } from './picker-events.js'
import { MandatePicker } from './MandatePicker.js'
import css from './References.module.css'
/** Product actions occupy the public left slot; native editor/upload/model owners stay intact. */
export function ComposerMenu({
  inputActions,
  useInput,
  insertReference,
  focusInput,
  viewMandates,
  openFiles,
  sessionId,
}: ComposerMenuProps) {
  const t = useText()
  const input = useInput((s) => s),
    [open, setOpen] = useState<'actions' | 'mandates' | null>(null),
    [error, setError] = useState(''),
    [query, setQuery] = useState('')
  const root = useRef<HTMLSpanElement>(null),
    span = useRef<ReturnType<NonNullable<ComposerMenuProps['inputActions']['captureInsertion']>>>()
  useEffect(
    () =>
      listenPicker(sessionId, ({ selection, query }) => {
        span.current = selection
        setQuery(query)
        setError('')
        setOpen('mandates')
      }),
    [sessionId],
  )
  useLayoutEffect(() => {
    if (!input || input.phase !== 'plain') return
    const mandate = parseMentions(input.draft).find(
      (row) => !input.occurrences?.some((item) => item.ref === row.mention),
    )
    const selection = mandate
      ? undefined
      : parseSelectionMentions(input.draft).find(
          (row) => !input.occurrences?.some((item) => item.ref === row.mention),
        )
    const row = mandate ?? selection
    if (!row) return
    const revision = input.draftRev ?? inputActions.captureInsertion?.().draftRev
    if (revision === undefined) return
    const clipboardStart = input.draft.indexOf(row.mention)
    if (clipboardStart < 0) return
    let delta = 0
    for (const occ of input.occurrences ?? []) {
      if (
        typeof occ.offset === 'number' &&
        typeof occ.length === 'number' &&
        occ.offset + occ.length <= clipboardStart
      ) {
        delta += occ.length - 1
      }
    }
    const start = clipboardStart - delta
    if (selection) primeSelectionReferences(selection.mention)
    const inserted = insertReference(
      {
        kind: 'reference',
        source: selection ? selectionSourceName : undefined,
        reference: row.mention,
        label: row.label,
      },
      { start, end: start + row.mention.length, draftRev: revision },
    )
    if (inserted && selection) {
      focusInput()
      notifySelectionDraftReady()
    }
  }, [input?.draft, input?.draftRev, input?.occurrences, insertReference, focusInput])
  const panelId = useId() + '-' + open
  useAnchoredPanel(root, panelId, !!open, 'picker', 'start', 'top')
  useEffect(() => {
    if (!open) return
    if (open === 'actions')
      root.current?.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus()
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return (
    <span
      ref={root}
      className={css.menuRoot}
      data-huohuo-composer-menu=""
      onMouseDown={(e) => {
        // Safari blurs the focused item with no relatedTarget before the next button's click.
        // Keep focus in the open menu so the click can still launch the native file picker.
        if (open && e.button === 0 && e.target instanceof Element && e.target.closest('button'))
          e.preventDefault()
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(null)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return
        e.preventDefault()
        e.stopPropagation()
        setOpen(null)
        root.current?.querySelector('button')?.focus()
      }}
    >
      <button
        aria-label={t('composer.add')}
        type="button"
        aria-haspopup={open === 'mandates' ? 'dialog' : 'menu'}
        aria-expanded={!!open}
        disabled={!input || input.phase !== 'plain'}
        onMouseDown={() => {
          span.current = inputActions.captureInsertion?.()
        }}
        onClick={() => {
          if (!open) span.current = inputActions.captureInsertion?.()
          setOpen(open ? null : 'actions')
          setError('')
        }}
      >
        ＋
      </button>
      {open === 'actions' && (
        <div
          id={panelId}
          className={css.menu}
          role="menu"
          aria-label={t('composer.menu')}
          onKeyDown={(e) => {
            if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
              e.preventDefault()
              const buttons = [
                  ...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]'),
                ],
                index = buttons.indexOf(document.activeElement as HTMLButtonElement)
              buttons[
                (index + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length
              ]?.focus()
            }
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setQuery('')
              setOpen('mandates')
            }}
          >
            <span>{t('composer.task')}</span>
            <small>@</small>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              if (root.current && openFiles(root.current)) {
                setOpen(null)
              } else setError(t('composer.error'))
            }}
          >
            <span>{t('composer.files')}</span>
            <small>{t('composer.fileTypes')}</small>
          </button>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {open === 'mandates' && (
        <MandatePicker
          panelId={panelId}
          initialQuery={query}
          back={() => {
            setOpen('actions')
            setError('')
          }}
          viewMandates={() => {
            setOpen(null)
            viewMandates()
          }}
          select={(candidate) => {
            const selection = span.current
            const ref = candidate.reference
            if (!selection || !ref || !parseMentions(ref).length) return false
            primeDraftReferences(ref)
            if (!insertReference(candidate, selection)) return false
            setOpen(null)
            focusInput()
            return true
          }}
        />
      )}
    </span>
  )
}
