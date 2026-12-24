import { Select } from '../shared/Select.js'
import css from '../Query.module.css'
import { draftNumber, type DraftNumber } from '../shared/draft-number.js'
import { pointDirections } from '../../index-alert.js'
import type { ContactRule } from './contact-rule.js'

export function IndexPointEditor({
  value,
  change,
}: {
  value: ContactRule<DraftNumber>
  change: (v: ContactRule<DraftNumber>) => void
}) {
  const c = value.condition
  if (c?.type !== 'numeric' || c.metric !== 'price')
    return <p role="alert">请先在对话里重新确认指数和点位条件。</p>
  return (
    <>
      <div className={css.actions}>
        <label>
          提醒条件
          <Select
            value={c.operator}
            onChange={(e) => change({ ...value, condition: { ...c, operator: e.target.value } })}
          >
            {Object.entries(pointDirections).map(([op, label]) => (
              <option key={op} value={op}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <label>
          提醒点位（点）
          <input
            type="number"
            min="0"
            step="any"
            required
            value={c.threshold}
            onChange={(e) =>
              change({ ...value, condition: { ...c, threshold: draftNumber(e.currentTarget) } })
            }
          />
        </label>
        <label>
          最短提醒间隔（分钟）
          <input
            type="number"
            min="0"
            max="43200"
            required
            value={value.cooldown_minutes ?? 60}
            onChange={(e) => change({ ...value, cooldown_minutes: draftNumber(e.currentTarget) })}
          />
        </label>
      </div>
      {c.threshold !== '' && c.threshold <= 0 && <p role="alert">提醒点位须大于 0。</p>}
      <p className={css.note}>
        首次检查已满足就提醒，持续满足不重复。离开后再次满足时遵守最短提醒间隔。
      </p>
    </>
  )
}
