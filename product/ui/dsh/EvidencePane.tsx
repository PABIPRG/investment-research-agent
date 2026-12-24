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
import type { UseSidebarRightTabInfo } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import { text } from '../i18n/runtime.js'
import { useText } from '../i18n/useText.js'
import { previewHref } from './citation-navigation.js'
import { Receipt, type Source } from './EvidenceReceipt.js'
import { FilePreview } from '../deliverables/FilePreview.js'
import css from './EvidencePane.module.css'

export const inlinePreviewWidth = 1000

type Citation = Source & { trigger: HTMLElement; focus: boolean }
type Selection = Citation | { actionUrl: string; trigger: HTMLElement; focus: true }
type Owner = { sessionId: string; useTabInfo: UseSidebarRightTabInfo }
export type EvidencePreview = {
  open: (selection: Citation) => void
  openFile: (actionUrl: string, trigger: HTMLElement) => void
  close: () => void
}
export const PreviewContext = createContext<EvidencePreview | null>(null)

// Keep the native dock, file links, change review and document renderers.
// The layout may persist a tab id, never a source URL or a file permission.
export function installEvidencePane(ctx: DshUiContext): EvidencePreview {
  const dock = ctx.sidebarRight
  const kind = 'huohuo-reference'
  let selection: Selection | undefined
  let owner: string | undefined
  const listeners = new Set<() => void>()
  const subscribe = (notify: () => void) => {
    listeners.add(notify)
    return () => {
      listeners.delete(notify)
    }
  }
  const select = (next?: Selection) => {
    owner = next ? dock.mounted.getSnapshot() : undefined
    selection = next
    for (const notify of listeners) notify()
    if (next && owner) dock.openTab(kind)
  }
  const preview: EvidencePreview = {
    open(next) {
      const href = previewHref(next.href, location.origin)
      if (href) select({ ...next, href })
    },
    openFile(actionUrl, trigger) {
      select({ actionUrl, trigger, focus: true })
    },
    close() {
      const previous = owner
      select()
      for (const tab of dock.openTabs.getSnapshot()) {
        if (tab.sessionId === previous && tab.kind === kind) dock.closeIn(tab.sessionId, tab.tabId)
      }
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
  function ReferenceTab({ sessionId, useTabInfo }: Owner) {
    const { tab, sidebar } = useTabInfo()
    const current = useSyncExternalStore(subscribe, () => selection)
    const owned = current && owner === sessionId
    useLayoutEffect(() => {
      // A previously persisted tab has no authenticated selection after reload.
      if (!owned && tab.visible) tab.actions.close()
    }, [owned, tab])
    if (!owned || !tab.visible) return null
    return (
      <Pane
        key={'actionUrl' in current ? current.actionUrl : current.href}
        selection={current}
        modal={sidebar.fullscreen && window.innerWidth < inlinePreviewWidth}
        dismiss={dismiss}
      />
    )
  }
  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: kind,
        kind,
        title: () => text(selection && 'actionUrl' in selection ? 'file.title' : 'source.title'),
      }),
    '火火研究预览标签',
  )
  ctx.effect(
    () =>
      dock.registerCloseHandler(kind, (sessionId) => {
        if (sessionId === owner) select()
      }),
    '火火研究预览退出',
  )
  ctx.slots.inject('sidebar.right.pane.tab', () =>
    ctx.slots.register({ name: 'sidebar.right.pane.tab', key: kind }, ReferenceTab),
  )
  return preview
}

function Pane({
  selection,
  modal,
  dismiss,
}: {
  selection: Selection
  modal: boolean
  dismiss: () => void
}) {
  const t = useText()
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const [detail, setDetail] = useState<Source>()
  const source = 'actionUrl' in selection ? undefined : (detail ?? selection)
  const title = t(source ? 'source.title' : 'file.title')
  const closeLabel = t(source ? 'source.close' : 'file.close')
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
        <h2>{title}</h2>
        {source && (
          <a
            href={source.href}
            aria-label={t('source.external')}
            title={t('source.external')}
            target="_blank"
            rel="noreferrer noopener"
          >
            <IconRightUpOutlineRegular size={16} />
          </a>
        )}
        <button
          ref={close}
          type="button"
          aria-label={closeLabel}
          title={closeLabel}
          onClick={dismiss}
        >
          <IconCloseOutlineRegular size={16} />
        </button>
      </header>
      {'actionUrl' in selection ? (
        <FilePreview actionUrl={selection.actionUrl} />
      ) : (
        source && <Receipt key={source.href} source={source} dismiss={dismiss} follow={setDetail} />
      )}
    </>
  )
  return modal ? (
    <dialog
      ref={dialog}
      data-defer-reminders
      className={css.pane}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        dismiss()
      }}
    >
      {content}
    </dialog>
  ) : (
    <aside className={css.pane} aria-label={title}>
      {content}
    </aside>
  )
}
