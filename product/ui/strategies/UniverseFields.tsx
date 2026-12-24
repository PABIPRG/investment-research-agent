import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { useId, type ReactNode } from 'react'
import { DatePicker } from '../shared/DatePicker.js'
import { todayIso } from '../shared/date-picker-model.js'
import form from '../Form.module.css'

type Universe = { board: boolean; name: string; asOf: string }

export function UniverseFields({
  value,
  onChange,
  busy,
  children,
}: {
  value: Universe
  onChange: (value: Universe) => void
  busy: boolean
  children: ReactNode
}) {
  const id = useId()
  const range = value.board ? 'board' : 'stocks'
  return (
    <>
      <SegmentedControl<typeof range>
        id={id}
        label="选择范围"
        value={range}
        disabled={busy}
        options={[
          { value: 'stocks', label: '按股票' },
          { value: 'board', label: '按板块' },
        ]}
        onChange={(next) => onChange({ ...value, board: next === 'board' })}
      />
      <div
        role="tabpanel"
        id={`${id}-stocks-panel`}
        aria-labelledby={`${id}-stocks`}
        hidden={value.board}
      >
        {!value.board && children}
      </div>
      <div
        role="tabpanel"
        id={`${id}-board-panel`}
        aria-labelledby={`${id}-board`}
        hidden={!value.board}
      >
        {value.board && (
          <div className={form.fields}>
            <div className={form.grid}>
              <label>
                板块或主题
                <input
                  required
                  value={value.name}
                  maxLength={40}
                  placeholder="例如光伏板块、航天板块"
                  disabled={busy}
                  onChange={(e) => onChange({ ...value, name: e.target.value })}
                />
              </label>
              <label>
                成分日期（选填）
                <DatePicker
                  value={value.asOf}
                  placeholder="当前名单"
                  max={todayIso()}
                  disabled={busy}
                  onChange={(asOf) => onChange({ ...value, asOf })}
                />
              </label>
            </div>
            <p className={form.hint}>
              {value.asOf
                ? '按当时的成分股回测，日期须在名单有效期内。找不到历史名单时会提示你。'
                : '当前名单只能用于之后的模拟跟踪。要回测过去的表现，请选择历史成分日期。'}
            </p>
          </div>
        )}
      </div>
    </>
  )
}
