import { useLayoutEffect, useRef } from 'react'
import { HOURS, MINUTES } from './date-picker-model.js'
import css from './Picker.module.css'

export function TimeColumn({
  unit,
  value,
  allowed,
  pick,
}: {
  unit: '时' | '分'
  value: string
  allowed?: (next: string) => boolean
  pick: (next: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  // Scroll only this wheel at open, without moving the surrounding form.
  useLayoutEffect(() => {
    const list = ref.current
    const item = list?.querySelector<HTMLElement>('[aria-selected=true]')
    if (!item || !list) return
    const offset = item.getBoundingClientRect().top - list.getBoundingClientRect().top
    list.scrollTop += offset - (list.clientHeight - item.offsetHeight) / 2
  }, [])
  return (
    <div className={css.timeCol}>
      <div className={css.timeColTitle}>{unit}</div>
      <div
        className={css.timeList}
        role="listbox"
        ref={ref}
        aria-label={unit === '时' ? '小时' : '分钟'}
      >
        {(unit === '时' ? HOURS : MINUTES).map((n) => (
          <button
            key={n}
            type="button"
            role="option"
            className={css.timeItem}
            disabled={allowed && !allowed(n)}
            aria-selected={value === n}
            onClick={() => pick(n)}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  )
}
