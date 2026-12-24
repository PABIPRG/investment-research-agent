import { TimeColumn } from './TimeColumn.js'
import { buildCalendarDays, nowTime, pad, WEEKS } from './date-picker-model.js'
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
      // A wrapping label can click the trigger again when this action swaps or closes the panel.
      onClick={(event) => event.preventDefault()}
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
          <TimeColumn unit="时" value={curH} pick={(h) => pickHm(h, curM)} />
          <TimeColumn unit="分" value={curM} pick={(m) => pickHm(curH, m)} />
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
