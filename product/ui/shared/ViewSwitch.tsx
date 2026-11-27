import { useRef } from 'react'
import { SlidingPill } from './SlidingPill.js'
import page from './Page.module.css'

/** The page-level view switch shared by every route that has more than one view. */
export function ViewSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
  className = '',
}: {
  label: string
  value: T
  options: Record<T, string>
  onChange: (value: T) => void
  className?: string
}) {
  const nav = useRef<HTMLElement>(null)
  return (
    <nav ref={nav} className={`${page.views} ${className}`} aria-label={label}>
      <SlidingPill container={nav} selected={value} variant="underline" />
      {(Object.entries(options) as [T, string][]).map(([key, text]) => (
        <button key={key} aria-pressed={key === value} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </nav>
  )
}
