import { forwardRef, type ComponentProps } from 'react'
import css from './Controls.module.css'

type SearchInputProps = Omit<ComponentProps<'input'>, 'type'> & {
  compact?: boolean
}

/** Shared search input with leading search icon and unified field styling. */
export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { compact = false, className, ...props },
  ref,
) {
  return (
    <span
      className={`${css.searchField}${className ? ` ${className}` : ''}`}
      data-compact={compact || undefined}
    >
      <svg
        className={css.searchIcon}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M10.5 10.5L13.5 13.5"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <input ref={ref} type="search" {...props} />
    </span>
  )
})
