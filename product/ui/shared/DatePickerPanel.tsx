import { buildCalendarDays, HOURS, MINUTES, nowTime, pad, WEEKS } from './date-picker-model.js'
import css from './Picker.module.css'

export function DatePickerPanel({
  panelId,
  withTime,
  required,
  current,
  date,
  time,
  today,
  view,
  step,
  dropUp,
  alignRight,
  dateDisabled,
  shiftMonth,
  pickDate,
  pickHm,
  setStep,
  pickToday,
  clear,
  close,
}: {
  panelId: string
  withTime: boolean
  required: boolean
  current: string
  date: string
  time: string
  today: string
  view: [number, number]
  step: 'calendar' | 'time'
  dropUp: boolean
  alignRight: boolean
  dateDisabled: (iso: string) => boolean
  shiftMonth: (delta: number) => void
  pickDate: (iso: string) => void
  pickHm: (h: string, m: string) => void
  setStep: (s: 'calendar' | 'time') => void
  pickToday: () => void
  clear: () => void
  close: () => void
}) {
  const [curH = '09', curM = '30'] = (time || nowTime()).split(':')
  const days = buildCalendarDays(view[0], view[1])

  return (
    <div
      id={panelId}
      role="dialog"
      aria-label={withTime ? '选择日期与时间' : '选择日期'}
      className={css.popover}
      data-placement={dropUp ? 'top' : 'bottom'}
      data-align={alignRight ? 'right' : 'left'}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          close()
        }
      }}
    >
      {step === 'calendar' ? (
        <>
          <div className={css.calHead}>
            <button
              type="button"
              className={css.navBtn}
              aria-label="上一年"
              onClick={() => shiftMonth(-12)}
            >
              «
            </button>
            <button
              type="button"
              className={css.navBtn}
              aria-label="上一月"
              onClick={() => shiftMonth(-1)}
            >
              ‹
            </button>
            <strong>
              {view[0]}年{pad(view[1] + 1)}月
            </strong>
            <button
              type="button"
              className={css.navBtn}
              aria-label="下一月"
              onClick={() => shiftMonth(1)}
            >
              ›
            </button>
            <button
              type="button"
              className={css.navBtn}
              aria-label="下一年"
              onClick={() => shiftMonth(12)}
            >
              »
            </button>
          </div>
          <div className={css.weekRow}>
            {WEEKS.map((w) => (
              <span key={w}>{w}</span>
            ))}
          </div>
          <div className={css.dayGrid}>
            {days.map((iso, i) =>
              iso ? (
                <button
                  key={iso}
                  type="button"
                  className={css.dayCell}
                  disabled={dateDisabled(iso)}
                  data-today={iso === today ? 'true' : undefined}
                  aria-selected={date === iso}
                  onClick={() => pickDate(iso)}
                >
                  {Number(iso.slice(8))}
                </button>
              ) : (
                <span key={`e-${i}`} />
              ),
            )}
          </div>
          {withTime && (
            <div className={css.inlineTime}>
              <span className={css.inlineTimeLabel}>时间</span>
              <button type="button" className={css.footBtn} onClick={() => setStep('time')}>
                {time || nowTime()} · 调整时分
              </button>
            </div>
          )}
        </>
      ) : (
        <div className={css.timeCols}>
          <div className={css.timeCol}>
            <div className={css.timeColTitle}>时</div>
            <div className={css.timeList}>
              {HOURS.map((h) => (
                <button
                  key={h}
                  type="button"
                  className={css.timeItem}
                  aria-selected={curH === h}
                  onClick={() => pickHm(h, curM)}
                >
                  {h}
                </button>
              ))}
            </div>
          </div>
          <div className={css.timeCol}>
            <div className={css.timeColTitle}>分</div>
            <div className={css.timeList}>
              {MINUTES.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={css.timeItem}
                  aria-selected={curM === m}
                  onClick={() => pickHm(curH, m)}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      <div className={css.footer}>
        {step === 'time' ? (
          <button type="button" className={css.footBtn} onClick={() => setStep('calendar')}>
            ‹ 返回日历
          </button>
        ) : (
          <>
            {!dateDisabled(today) && (
              <button type="button" className={css.footBtn} onClick={pickToday}>
                {withTime ? '此刻' : '今天'}
              </button>
            )}
            {!required && current && (
              <button type="button" className={css.footBtn} onClick={clear}>
                清空
              </button>
            )}
          </>
        )}
        {withTime && (
          <button type="button" className={`${css.footBtn} ${css.footDone}`} onClick={close}>
            确定
          </button>
        )}
      </div>
    </div>
  )
}
