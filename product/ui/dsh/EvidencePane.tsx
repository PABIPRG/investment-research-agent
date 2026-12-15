import {
  createContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import {
  IconCloseOutlineRegular,
  IconChevronRightOutlineRegular,
  IconRightUpOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { DshUiContext } from '../dsh-face.js'
import { useText } from '../i18n/useText.js'
import { evidenceKey, previewHref } from './citation-navigation.js'
import css from './EvidencePane.module.css'

export const inlinePreviewWidth = 1000

type Source = { href: string; label: string }
type Selection = Source & { trigger: HTMLElement; focus: boolean }
type Owner = { width: number; viewportWidth: number; canShow: boolean }
export type EvidencePreview = {
  open: (selection: Selection) => void
  close: () => void
}
export const PreviewContext = createContext<EvidencePreview | null>(null)

// The rightbar is a root slot. Keep only its transient selection per installed
// shell and discard it when the owning conversation leaves the screen.
export function installEvidencePane(ctx: DshUiContext): EvidencePreview {
  let selection: Selection | undefined
  const listeners = new Set<() => void>()
  const subscribe = (notify: () => void) => {
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
    }
  }
  const select = (next?: Selection) => {
    selection = next
    for (const notify of listeners) notify()
  }
  const preview: EvidencePreview = {
    open(next) {
      const href = previewHref(next.href, location.origin)
      if (href) select({ ...next, href })
    },
    close() {
      select()
    },
  }
  // Two citations can point to the same document. An Escape handler already
  // attached to that document must return to the most recently used trigger.
  const dismiss = () => {
    const trigger = selection?.trigger
    preview.close()
    // Triggers outside a modal stay inert until React has closed the dialog.
    queueMicrotask(() => {
      if (!selection && trigger?.isConnected) trigger.focus({ preventScroll: true })
    })
  }
  function Rightbar({ width, viewportWidth, canShow }: Owner) {
    const current = useSyncExternalStore(subscribe, () => selection)
    const inline = canShow && viewportWidth >= inlinePreviewWidth
    const visible = !!current
    useLayoutEffect(() => {
      if (!visible) return
      ctx.layout.openRightbar(inline, !inline)
      return () => ctx.layout.closeRightbar()
    }, [visible, inline])
    if (!current) return null
    return (
      <Pane key={current.href} selection={current} width={inline ? width : 0} dismiss={dismiss} />
    )
  }
  ctx.slots.inject('rightbar', () =>
    ctx.slots.register({ name: 'rightbar', priority: -100 }, Rightbar),
  )
  return preview
}

function Pane({
  selection,
  width,
  dismiss,
}: {
  selection: Selection
  width: number
  dismiss: () => void
}) {
  const t = useText()
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const modal = width === 0
  const [detail, setDetail] = useState<Source>()
  const source = detail ?? selection
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => {
      node?.close()
    }
  }, [modal])
  useLayoutEffect(() => {
    if (selection.focus || modal) close.current?.focus()
  }, [selection, modal])
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !document.querySelector('dialog:modal')
      )
        dismiss()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [dismiss])
  const content = (
    <>
      <header>
        {detail && (
          <button
            type="button"
            aria-label={t('source.back')}
            title={t('source.back')}
            onClick={() => {
              setDetail(undefined)
              close.current?.focus()
            }}
          >
            <IconChevronRightOutlineRegular className={css.back} size={16} />
          </button>
        )}
        <h2>{t('source.title')}</h2>
        <a
          href={source.href}
          aria-label={t('source.external')}
          title={t('source.external')}
          target="_blank"
          rel="noreferrer noopener"
        >
          <IconRightUpOutlineRegular size={16} />
        </a>
        <button
          ref={close}
          type="button"
          aria-label={t('source.close')}
          title={t('source.close')}
          onClick={dismiss}
        >
          <IconCloseOutlineRegular size={16} />
        </button>
      </header>
      <Receipt key={source.href} source={source} dismiss={dismiss} follow={setDetail} />
    </>
  )
  return modal ? (
    <dialog
      ref={dialog}
      data-defer-reminders
      className={css.pane}
      aria-label={t('source.title')}
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
    >
      {content}
    </dialog>
  ) : (
    <aside className={css.pane} aria-label={t('source.title')} style={{ width }}>
      {content}
    </aside>
  )
}

function Receipt({
  source,
  dismiss,
  follow,
}: {
  source: Source
  dismiss: () => void
  follow: (entry: Source) => void
}) {
  const t = useText()
  const [attempt, retry] = useState(0)
  const [phase, setPhase] = useState<'loading' | 'error' | 'ready'>('loading')
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    const doc = frame.current?.contentDocument
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        dismiss()
      }
    }
    // Keep a saved subentry inside the pane without adding iframe navigations
    // to the app's back stack. External originals still open in their own tab.
    const visit = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return
      const anchor = (event.target as Element).closest<HTMLAnchorElement>('a[href]:not([target])')
      if (!anchor) return
      event.preventDefault()
      const origin = location.origin
      const href = previewHref(anchor.href, origin)
      if (!href || evidenceKey(href, origin, true) !== evidenceKey(source.href, origin, true))
        return
      const url = new URL(href, origin)
      if (
        !url.searchParams.get('path') ||
        url.searchParams.get('huohuoInstance') !==
          new URL(source.href, origin).searchParams.get('huohuoInstance')
      )
        return
      follow({ href, label: anchor.innerText || source.label })
    }
    doc?.addEventListener('keydown', escape)
    doc?.addEventListener('click', visit)
    return () => {
      doc?.removeEventListener('keydown', escape)
      doc?.removeEventListener('click', visit)
    }
  }, [phase, dismiss, source, follow])
  return (
    <>
      {phase === 'loading' && <p role="status">{t('source.loading')}</p>}
      {phase === 'error' && (
        <p role="alert">
          {t('source.error')}
          <button
            onClick={() => {
              setPhase('loading')
              retry((n) => n + 1)
            }}
          >
            {t('common.retry')}
          </button>
        </p>
      )}
      <iframe
        key={attempt}
        ref={frame}
        title={source.label}
        src={source.href}
        referrerPolicy="no-referrer"
        hidden={phase !== 'ready'}
        onLoad={(e) => {
          const body = e.currentTarget.contentDocument?.body
          setPhase(body?.dataset.evidenceStatus === '200' ? 'ready' : 'error')
        }}
        onError={() => setPhase('error')}
      />
    </>
  )
}
