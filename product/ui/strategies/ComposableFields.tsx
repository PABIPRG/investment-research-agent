import { draftNumber } from '../shared/draft-number.js'
import { FieldGroup } from '../shared/FieldGroup.js'
import { Select } from '../shared/Select.js'
import type { ComposableDraft } from './composable-model.js'
import form from '../Form.module.css'
import css from './Composition.module.css'

const fields = [
  ['volume', '成交量'],
  ['close', '收盘价'],
  ['open', '开盘价'],
  ['high', '最高价'],
  ['low', '最低价'],
] as const
const exits = [
  ['targetEnabled', 'targetPercent', '收益率高于（%）', 0, 1000],
  ['floorEnabled', 'floorPercent', '收益率低于（%）', -100, 1000],
  ['timeEnabled', 'maxBars', '持有满几根 K 线', 1, 500],
] as const
const costs = [
  ['commissionBps', '佣金'],
  ['sellTaxBps', '卖出税'],
  ['slippageBps', '滑点'],
] as const

type Condition = ComposableDraft['conditions'][number]

export function ComposableFields({
  value,
  onChange,
  busy,
}: {
  value: ComposableDraft
  onChange: (value: ComposableDraft) => void
  busy: boolean
}) {
  const update = <K extends keyof ComposableDraft>(key: K, next: ComposableDraft[K]) =>
    onChange({ ...value, [key]: next })
  const condition = (index: number, patch: Partial<Condition>) =>
    update(
      'conditions',
      value.conditions.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    )
  const intraday = value.timeframe !== '1d'
  return (
    <>
      <FieldGroup title="买入条件" hint="按已收盘的 K 线判断，满足条件后在下一根开盘时模拟买入。">
        <div className={css.pair}>
          <label>
            K 线周期
            <Select
              value={value.timeframe}
              disabled={busy}
              onChange={(e) => update('timeframe', e.target.value)}
            >
              <option value="1d">日线</option>
              {[60, 30, 15, 5, 1].map((minutes) => (
                <option key={minutes} value={minutes + 'm'}>
                  {minutes} 分钟
                </option>
              ))}
            </Select>
          </label>
          <label>
            触发方式
            <Select
              value={value.match}
              disabled={busy}
              onChange={(e) => update('match', e.target.value as 'all' | 'any')}
            >
              <option value="all">全部满足</option>
              <option value="any">任一满足</option>
            </Select>
          </label>
        </div>
        {intraday && (
          <p className={form.hint}>
            {value.timeframe === '1m'
              ? '仅支持新浪近期未复权行情。区间内缺少 K 线时无法完成回测。'
              : '起始日距最近收盘日超过 45 天时，使用 BaoStock 前复权行情，最早从 2020-01-02 开始。近期使用新浪未复权行情。已绑定的策略按约定执行。'}
          </p>
        )}
        {value.conditions.map((item, index) => (
          <div className={css.condition} key={index} role="group" aria-label={`条件 ${index + 1}`}>
            <div className={css.heading}>
              <span>条件 {index + 1}</span>
              {value.conditions.length > 2 && (
                <button
                  type="button"
                  aria-label={`移除条件 ${index + 1}`}
                  disabled={busy}
                  onClick={() =>
                    update(
                      'conditions',
                      value.conditions.filter((_, i) => i !== index),
                    )
                  }
                >
                  移除
                </button>
              )}
            </div>
            <div className={css.pair}>
              <label>
                指标
                <Select
                  value={item.field}
                  disabled={busy}
                  onChange={(e) =>
                    condition(index, { field: e.target.value as Condition['field'] })
                  }
                >
                  {fields.map(([id, label]) => (
                    <option key={id} value={id}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
              <label>
                {intraday && !item.daily ? '与几根前相比' : '与几天前相比'}
                <input
                  type="number"
                  min={1}
                  max={250}
                  required
                  value={item.lookback}
                  disabled={busy}
                  onChange={(e) => condition(index, { lookback: draftNumber(e.currentTarget) })}
                />
              </label>
              <label>
                变化率
                <Select
                  value={item.comparison}
                  disabled={busy}
                  onChange={(e) =>
                    condition(index, { comparison: e.target.value as Condition['comparison'] })
                  }
                >
                  <option value="gt">大于</option>
                  <option value="gte">大于等于</option>
                  <option value="lt">小于</option>
                  <option value="lte">小于等于</option>
                </Select>
              </label>
              <label>
                阈值（%）
                <input
                  type="number"
                  min={-100}
                  max={1000}
                  step="any"
                  required
                  value={item.percent}
                  disabled={busy}
                  onChange={(e) => condition(index, { percent: draftNumber(e.currentTarget) })}
                />
              </label>
            </div>
            {intraday && (
              <label className={form.choice}>
                <input
                  type="checkbox"
                  checked={!!item.daily}
                  disabled={busy}
                  onChange={(e) => condition(index, { daily: e.target.checked })}
                />
                按已收盘日线计算
              </label>
            )}
          </div>
        ))}
        {value.conditions.length < 6 && (
          <button
            className={css.add}
            type="button"
            disabled={busy}
            onClick={() =>
              update('conditions', [
                ...value.conditions,
                { field: 'close', comparison: 'gte', lookback: 1, percent: 0 },
              ])
            }
          >
            添加条件
          </button>
        )}
      </FieldGroup>
      <FieldGroup
        title="卖出条件"
        hint="从上到下依次判断，满足一项就模拟卖出。收益率触发后在下一根开盘卖出，到期则在当根收盘卖出。"
      >
        {exits.map(([flag, key, label, min, max]) => (
          <div key={key} className={css.exit}>
            <label className={form.choice}>
              <input
                type="checkbox"
                checked={value[flag]}
                disabled={busy}
                onChange={(e) => update(flag, e.target.checked)}
              />
              {label}
            </label>
            <input
              aria-label={label}
              type="number"
              min={min}
              max={max}
              step={key === 'maxBars' ? 1 : 'any'}
              required={value[flag]}
              value={value[key]}
              disabled={busy || !value[flag]}
              onChange={(e) => update(key, draftNumber(e.currentTarget))}
            />
          </div>
        ))}
      </FieldGroup>
      <FieldGroup
        title="交易费用"
        hint="单位为基点，1 基点等于 0.01%。佣金和滑点按买卖双边计算，填 0 表示不计。"
      >
        <div className={css.costs}>
          {costs.map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                type="number"
                min={0}
                max={1000}
                required
                step="any"
                value={value[key]}
                disabled={busy}
                onChange={(e) => update(key, draftNumber(e.currentTarget))}
              />
            </label>
          ))}
        </div>
      </FieldGroup>
    </>
  )
}
