import { useRef, type ReactNode } from 'react'
import { SlidingPill } from './SlidingPill.js'
import page from './Page.module.css'

/** The page-level view switch shared by every route that has more than one view. */
export function ViewSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
  disabled = false,
}: {
  label: string
  value: T
  options: Record<T, ReactNode>
  disabled?: boolean
  onChange: (value: T, button: HTMLButtonElement) => void
  className?: string
}) {
  const nav = useRef<HTMLElement>(null)
  return (
    <nav ref={nav} className={`${page.views} ${className}`} aria-label={label}>
      <SlidingPill container={nav} selected={value} />
      {(Object.entries(options) as [T, ReactNode][]).map(([key, text]) => (
        <button
          type="button"
          key={key}
          aria-pressed={key === value}
          disabled={disabled}
          onClick={(e) => onChange(key, e.currentTarget)}
        >
          {text}
        </button>
      ))}
    </nav>
  )
}
