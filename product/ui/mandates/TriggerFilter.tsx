import { InfoTip } from '../shared/InfoTip.js'
import { Select } from '../shared/Select.js'
import type { MandateController } from './useMandates.js'
import { mandateHooks, matchesTrigger, triggerLabels } from './triggers.js'
import business from '../Business.module.css'
import controls from '../shared/Controls.module.css'
import css from './Triggers.module.css'

export function TriggerFilter({ model }: { model: MandateController }) {
  const { items, filter, trigger, setTrigger } = model
  const statusRows = items.filter((x) => filter === 'all' || x.mandate.status === filter)
  const rows = statusRows.filter((x) => matchesTrigger(x, trigger))
  const hooks = [...new Map(rows.flatMap(mandateHooks).map((h) => [h.id, h])).values()]
  const tipText = hooks.length
    ? `当前筛选命中 ${hooks.length} 类自动跟进条件：${hooks.map((h) => `${h.label}（${h.description}）`).join('；')}`
    : '当前筛选下的委托暂未设置自动触发条件；配置价格、财报或定时跟进规则后，将按约定自动继续跟进。'
  return (
    <div className={`${controls.controls} ${css.root}`}>
      <div className={css.filter}>
        <span className={css.filterLabel}>
          跟进方式
          <InfoTip label="什么时候会继续跟进" text={tipText} align="start" />
        </span>
        <div className={css.selectWrap}>
          <Select
            aria-label="跟进方式"
            value={trigger}
            onChange={(e) => setTrigger(e.target.value)}
          >
            {Object.entries(triggerLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
                {value === 'all'
                  ? ''
                  : `（${statusRows.filter((x) => matchesTrigger(x, value)).length}）`}
              </option>
            ))}
          </Select>
        </div>
      </div>
    </div>
  )
}

export function TriggerSummary({ item }: { item: MandateController['items'][number] }) {
  const hooks = mandateHooks(item)
  return (
    <section>
      <h3>什么时候继续跟进</h3>
      {hooks.length ? (
        <ul>
          {hooks.map((h) => (
            <li key={h.id}>
              <strong>{h.label}</strong>：{h.description}
            </li>
          ))}
        </ul>
      ) : (
        <p>暂未接入自动跟进，已保存的委托和研究记录仍保留。</p>
      )}
      <p className={business.note}>
        暂停或结束后不再继续跟进。到时提醒与定时检查的具体时间，可在联系约定中核对。
      </p>
    </section>
  )
}
