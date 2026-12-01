import { useEffect, useId, useRef, useState } from 'react'
import { nowTime, parseYm, splitDateTime, todayIso } from './date-picker-model.js'
import { DatePickerPanel } from './DatePickerPanel.js'
import css from './Picker.module.css'

/** Unified custom calendar (and optional time) picker replacing native date/datetime-local popups. */
export function DatePicker({
  value,
  defaultValue = '',
  onChange,
  min,
  max,
  name,
  required = false,
  disabled = false,
  withTime = false,
  placeholder,
}: {
  value?: string
  defaultValue?: string
  onChange?: (value: string) => void
  min?: string
  max?: string
  name?: string
  required?: boolean
  disabled?: boolean
  withTime?: boolean
  placeholder?: string
}) {
  const controlled = value !== undefined
  const [inner, setInner] = useState(defaultValue)
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const [alignRight, setAlignRight] = useState(false)
  const current = controlled ? value : inner
  const parts = splitDateTime(current)
  const [view, setView] = useState<[number, number]>(() => parseYm(parts.date))
  const [step, setStep] = useState<'calendar' | 'time'>('calendar')
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelId = useId()
  const today = todayIso()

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
    setView(parseYm(parts.date))
    setStep('calendar')
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect) {
      const needed = withTime ? 360 : 310
      setDropUp(window.innerHeight - rect.bottom < needed && rect.top > needed)
      setAlignRight(window.innerWidth - rect.left < 288 && rect.right > 288)
    }
    setOpen(true)
  }

  const dateDisabled = (iso: string) =>
    Boolean((min && iso < min.slice(0, 10)) || (max && iso > max.slice(0, 10)))

  const shiftMonth = (delta: number) =>
    setView(([y, m]) => {
      const next = new Date(y, m + delta, 1)
      return [next.getFullYear(), next.getMonth()]
    })

  const pickDate = (iso: string) => {
    if (dateDisabled(iso)) return
    if (!withTime) {
      emit(iso)
      setOpen(false)
      triggerRef.current?.focus()
    } else {
      emit(`${iso}T${parts.time || nowTime()}`)
    }
  }

  const pickHm = (h: string, m: string) => {
    const fallback = max && today > max.slice(0, 10) ? max.slice(0, 10) : today
    emit(`${parts.date || fallback}T${h}:${m}`)
  }

  const displayText = current
    ? withTime
      ? `${parts.date} ${parts.time || '00:00'}`
      : parts.date
    : (placeholder ?? (withTime ? '选择日期与时间' : '选择日期'))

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
        <span>{displayText}</span>
        <svg className={css.icon} viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <rect
            x="2.5"
            y="3.5"
            width="11"
            height="10"
            rx="1.8"
            stroke="currentColor"
            strokeWidth="1.4"
          />
          <path
            d="M5.5 2v2.5M10.5 2v2.5M2.5 6.8h11"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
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
        <DatePickerPanel
          panelId={panelId}
          withTime={withTime}
          required={required}
          current={current}
          date={parts.date}
          time={parts.time}
          today={today}
          view={view}
          step={step}
          dropUp={dropUp}
          alignRight={alignRight}
          dateDisabled={dateDisabled}
          shiftMonth={shiftMonth}
          pickDate={pickDate}
          pickHm={pickHm}
          setStep={setStep}
          pickToday={() => {
            emit(withTime ? `${today}T${nowTime()}` : today)
            setView(parseYm(today))
            if (!withTime) setOpen(false)
          }}
          clear={() => {
            emit('')
            setOpen(false)
          }}
          close={() => {
            setOpen(false)
            triggerRef.current?.focus()
          }}
        />
      )}
    </span>
  )
}
