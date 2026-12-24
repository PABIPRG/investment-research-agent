import { useEffect, useRef, useState } from 'react'
import { useText } from '../i18n/useText.js'
import { evidenceKey, previewHref } from './citation-navigation.js'

export type Source = { href: string; label: string }

export function Receipt({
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
