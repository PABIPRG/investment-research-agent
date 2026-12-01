import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ComponentProps,
  type ReactNode,
} from 'react'
import css from './Controls.module.css'

type OptionItem = {
  value: string
  label: string
  disabled: boolean
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

function collectOptions(children: ReactNode): OptionItem[] {
  const items: OptionItem[] = []
  Children.forEach(children, (child) => {
    if (
      !isValidElement<{ children?: ReactNode; value?: string | number; disabled?: boolean }>(child)
    )
      return
    if (child.type === 'option') {
      const label = textOf(child.props.children)
      const value = child.props.value !== undefined ? String(child.props.value) : label
      items.push({ value, label, disabled: Boolean(child.props.disabled) })
    } else if (child.props.children) {
      items.push(...collectOptions(child.props.children))
    }
  })
  return items
}

/** Unified custom dropdown preserving native form value, validation and keyboard semantics. */
export function Select({
  value,
  defaultValue,
  onChange,
  name,
  disabled = false,
  required = false,
  id,
  className,
  style,
  children,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: ComponentProps<'select'>) {
  const options = useMemo(() => collectOptions(children), [children])
  const controlled = value !== undefined
  const initial =
    defaultValue !== undefined
      ? String(defaultValue)
      : (options.find((o) => !o.disabled)?.value ?? options[0]?.value ?? '')
  const [innerValue, setInnerValue] = useState(initial)
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const [active, setActive] = useState(-1)
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listId = useId()

  const currentValue = controlled ? String(value) : innerValue
  const selectedIndex = options.findIndex((o) => o.value === currentValue)
  const selected = selectedIndex >= 0 ? options[selectedIndex] : options[0]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const openMenu = () => {
    if (disabled) return
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect) {
      const spaceBelow = window.innerHeight - rect.bottom
      const needed = Math.min(options.length * 36 + 16, 248)
      setDropUp(spaceBelow < needed && rect.top > spaceBelow)
    }
    const next =
      selectedIndex >= 0 && !options[selectedIndex]?.disabled
        ? selectedIndex
        : options.findIndex((o) => !o.disabled)
    setActive(next)
    setOpen(true)
  }

  const choose = (item: OptionItem) => {
    if (item.disabled) return
    if (!controlled) setInnerValue(item.value)
    setOpen(false)
    triggerRef.current?.focus()
    if (onChange && item.value !== currentValue) {
      const target = { value: item.value, name: name ?? '' }
      onChange({ target, currentTarget: target } as unknown as ChangeEvent<HTMLSelectElement>)
    }
  }

  const move = (dir: 1 | -1) => {
    if (!options.length) return
    let idx = active
    for (let step = 0; step < options.length; step++) {
      idx =
        idx < 0
          ? dir === 1
            ? 0
            : options.length - 1
          : (idx + dir + options.length) % options.length
      if (!options[idx].disabled) {
        setActive(idx)
        return
      }
    }
  }

  return (
    <span
      ref={rootRef}
      className={`${css.select}${className ? ` ${className}` : ''}`}
      style={style}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        className={css.selectTrigger}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
        data-placeholder={selected?.disabled || !selected?.value ? 'true' : undefined}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            if (!open) openMenu()
            else move(1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) openMenu()
            else move(-1)
          } else if ((e.key === 'Enter' || e.key === ' ') && open) {
            e.preventDefault()
            if (active >= 0 && options[active]) choose(options[active])
          } else if (e.key === 'Tab' && open) {
            setOpen(false)
          }
        }}
      >
        <span className={css.selectLabel}>{selected?.label ?? ''}</span>
        <svg className={css.selectArrow} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="m4 6 4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {(name || required) && (
        <input
          className={css.selectNative}
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          value={currentValue}
          required={required}
          disabled={disabled}
          onChange={() => {}}
        />
      )}
      {open && (
        <ul
          id={listId}
          role="listbox"
          className={css.selectMenu}
          data-placement={dropUp ? 'top' : 'bottom'}
        >
          {options.map((item, i) => {
            const isSelected = item.value === currentValue
            return (
              <li
                key={`${item.value}-${i}`}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={isSelected}
              >
                <button
                  type="button"
                  className={css.selectOption}
                  disabled={item.disabled}
                  data-active={i === active || undefined}
                  aria-selected={isSelected}
                  onMouseEnter={() => {
                    if (!item.disabled) setActive(i)
                  }}
                  onClick={() => choose(item)}
                >
                  <span>{item.label}</span>
                  {isSelected && (
                    <svg className={css.selectCheck} viewBox="0 0 16 16" aria-hidden="true">
                      <path
                        d="M3.5 8.5 6.5 11.5 12.5 5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </span>
  )
}
