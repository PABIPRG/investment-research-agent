import { useText } from '../i18n/useText.js'
import { useLayoutEffect, useRef, useState } from 'react'
import { DetailPanel } from '../DetailPanel.js'
import css from './ExpandableText.module.css'
/** Bounded preview; the original text remains available without changing business state. */
export function ExpandableText({
  text,
  label,
  lines = 2,
  tone = 'body',
  title,
}: {
  text: string
  label: string
  lines?: 1 | 2 | 3
  tone?: 'body' | 'muted' | 'strong'
  title?: string
}) {
  const t = useText()
  const preview = useRef<HTMLSpanElement>(null)
  const [clipped, setClipped] = useState(false),
    [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const element = preview.current
    if (!element) return
    const measure = () =>
      setClipped(
        element.clientHeight > 0 &&
          (element.scrollHeight > element.clientHeight + 1 ||
            element.scrollWidth > element.clientWidth + 1),
      )
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [text, lines])
  return (
    <>
      <span className={css.root} data-tone={tone} data-expandable-text={label}>
        <span
          ref={preview}
          className={css.preview}
          data-lines={lines}
          title={title || (clipped ? text : undefined)}
        >
          {text}
        </span>
        {clipped && (
          <button
            type="button"
            className={css.reveal}
            aria-label={t('text.viewLabel', { label })}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            {t('text.view')}
          </button>
        )}
      </span>
      {open && (
        <DetailPanel compact title={t('text.full', { label })} close={() => setOpen(false)}>
          <p className={css.fullText}>{text}</p>
        </DetailPanel>
      )}
    </>
  )
}
