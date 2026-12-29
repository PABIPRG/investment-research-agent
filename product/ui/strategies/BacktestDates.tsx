import { useState } from 'react'
import { DatePicker } from '../shared/DatePicker.js'
import { backtestRange, earliestBacktestStart } from './backtest-range.js'
import type { Strategy } from './model.js'
import css from '../Business.module.css'

export function BacktestDates({ strategy, busy }: { strategy?: Strategy; busy: boolean }) {
  const { start, end, max } = backtestRange(strategy)
  const [startDate, setStartDate] = useState(start)
  const [endDate, setEndDate] = useState(end)
  const earliest = earliestBacktestStart(endDate, strategy)
  return (
    <>
      <label>
        开始日期
        <DatePicker
          name="start"
          required
          min={strategy?.universe?.valid_from}
          max={max}
          value={startDate}
          onChange={setStartDate}
          disabled={busy}
        />
      </label>
      <label>
        结束日期
        <DatePicker
          name="end"
          min={strategy?.universe?.valid_from}
          max={max}
          required
          value={endDate}
          onChange={setEndDate}
          disabled={busy}
        />
      </label>
      {earliest && Date.parse(endDate) - Date.parse(earliest) >= 40 * 86400000 && (
        <div className={css.tools}>
          <button
            type="button"
            disabled={busy || startDate === earliest}
            onClick={() => setStartDate(earliest)}
          >
            从 {earliest} 开始
          </button>
        </div>
      )}
    </>
  )
}
