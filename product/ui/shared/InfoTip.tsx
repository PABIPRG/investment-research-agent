import { useEffect, useId, useRef, useState } from 'react'
import { useAnchoredPanel } from './useAnchoredPanel.js'
import css from './InfoTip.module.css'

/** 圆底 i 信息提示图标，悬停或聚焦时展示简洁含义说明。 */
export function InfoTip({
  text,
  label = '查看说明',
  align = 'start',
  placement = 'bottom',
}: {
  text: string
  label?: string
  align?: 'start' | 'center' | 'end'
  placement?: 'top' | 'bottom'
}) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState<'hover' | 'focus' | 'pinned'>()
  const open = !!mode
  useAnchoredPanel(button, id, open, 'hint', align, placement)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!button.current?.parentElement?.contains(event.target as Node)) setMode(undefined)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return (
    <span
      className={css.wrap}
      data-open={open ? 'true' : undefined}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setMode(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          setMode(undefined)
        }
      }}
    >
      <button
        ref={button}
        type="button"
        className={css.tipBtn}
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setMode((old) => old ?? 'hover')
        }}
        onPointerLeave={() => setMode((old) => (old === 'hover' ? undefined : old))}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) setMode('focus')
        }}
        onClick={(e) => {
          e.stopPropagation()
          setMode((old) => (old === 'pinned' || old === 'focus' ? undefined : 'pinned'))
        }}
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="4.75" r="0.95" fill="currentColor" />
          <path d="M8 7.35v4.15" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
        </svg>
      </button>
      <span id={id} role="tooltip" className={css.bubble} hidden={!open}>
        {text}
      </span>
    </span>
  )
}
