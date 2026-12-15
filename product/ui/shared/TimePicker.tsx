import { TimeColumn } from './TimeColumn.js'
import { MINUTES } from './date-picker-model.js'
import { useAnchoredPanel } from './useAnchoredPanel.js'
import { useEffect, useId, useRef, useState } from 'react'
import css from './Picker.module.css'

function parseTime(v: string): [string, string] {
  const m = /^(\d{2}):(\d{2})/.exec(v)
  return m ? [m[1], m[2]] : ['', '']
}

function inRange(candidate: string, min?: string, max?: string): boolean {
  if (min && candidate < min) return false
  if (max && candidate > max) return false
  return true
}

/** Unified custom HH:mm time picker replacing native browser clock popups. */
export function TimePicker({
  value,
  defaultValue = '',
  onChange,
  min,
  max,
  name,
  required = false,
  disabled = false,
  placeholder = '选择时间',
}: {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  min?: string
  max?: string
  name?: string
  required?: boolean
  disabled?: boolean
  placeholder?: string
}) {
  const controlled = value !== undefined
  const [inner, setInner] = useState(defaultValue)
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  useAnchoredPanel(triggerRef, panelId, open, 'picker')

  const current = controlled ? value : inner
  const [curH, curM] = parseTime(current)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const emit = (next: string) => {
    if (!controlled) setInner(next)
    onChange?.(next)
  }

  const openPanel = () => {
    if (disabled) return
    setOpen(true)
  }

  const pickHour = (h: string) => {
    const m = curM || '00'
    if (inRange(`${h}:${m}`, min, max)) {
      emit(`${h}:${m}`)
      return
    }
    const validMin = MINUTES.find((mm) => inRange(`${h}:${mm}`, min, max))
    if (validMin) emit(`${h}:${validMin}`)
  }

  const pickMinute = (m: string) => {
    const h = curH || (min ? min.slice(0, 2) : '09')
    if (inRange(`${h}:${m}`, min, max)) emit(`${h}:${m}`)
  }

  const hourAllowed = (h: string) => MINUTES.some((m) => inRange(`${h}:${m}`, min, max))
  const minuteAllowed = (m: string) => {
    const h = curH || (min ? min.slice(0, 2) : '09')
    return inRange(`${h}:${m}`, min, max)
  }

  return (
    <span ref={rootRef} className={css.root}>
      <button
        ref={triggerRef}
        type="button"
        className={css.trigger}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={panelId}
        data-empty={!current ? 'true' : undefined}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
          }
        }}
      >
        <span>{current || placeholder}</span>
        <svg className={css.icon} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="5.5" stroke="currentColor" strokeWidth="1.4" />
          <path
            d="M8 5v3.2l2.1 1.3"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {(name || required) && (
        <input
          className={css.native}
          tabIndex={-1}
          aria-hidden="true"
          name={name}
          value={current}
          required={required}
          disabled={disabled}
          onChange={() => {}}
        />
      )}
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="选择时间"
          className={`${css.popover} ${css.timePopover}`}
          // A wrapping label can click the trigger again when this action swaps or closes the panel.
          onClick={(event) => event.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setOpen(false)
              triggerRef.current?.focus()
            }
          }}
        >
          <div className={css.timeCols}>
            <TimeColumn unit="时" value={curH} allowed={hourAllowed} pick={pickHour} />
            <TimeColumn unit="分" value={curM} allowed={minuteAllowed} pick={pickMinute} />
          </div>
          <div className={css.footer}>
            {!required && current && (
              <button
                type="button"
                className={css.footBtn}
                onClick={() => {
                  emit('')
                  setOpen(false)
                }}
              >
                清空
              </button>
            )}
            <button
              type="button"
              className={`${css.footBtn} ${css.footDone}`}
              onClick={() => {
                setOpen(false)
                triggerRef.current?.focus()
              }}
            >
              确定
            </button>
          </div>
        </div>
      )}
    </span>
  )
}
