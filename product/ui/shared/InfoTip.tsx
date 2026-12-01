import { useId, useState } from 'react'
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
  const [open, setOpen] = useState(false)
  return (
    <span
      className={css.wrap}
      data-open={open ? 'true' : undefined}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        className={css.tipBtn}
        aria-label={label}
        aria-describedby={id}
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="4.75" r="0.95" fill="currentColor" />
          <path d="M8 7.35v4.15" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
        </svg>
      </button>
      <span
        id={id}
        role="tooltip"
        className={css.bubble}
        data-align={align}
        data-placement={placement}
      >
        {text}
      </span>
    </span>
  )
}
