import { FieldGroup } from '../shared/FieldGroup.js'
import { Select } from '../shared/Select.js'
import type { ComposableDraft } from './composable-model.js'
import form from '../Form.module.css'

const fields = [
  ['volume', '成交量'],
  ['close', '收盘价'],
  ['open', '开盘价'],
  ['high', '最高价'],
  ['low', '最低价'],
] as const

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
  const condition = (index: number, patch: Partial<ComposableDraft['conditions'][number]>) =>
    update(
      'conditions',
      value.conditions.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    )
  return (
    <FieldGroup title="组合条件与退出">
      <div className={form.grid}>
        <label>
          K 线周期
          <Select
            value={value.timeframe}
            disabled={busy}
            onChange={(e) => update('timeframe', e.target.value)}
          >
            <option value="1d">日线</option>
            <option value="60m">60 分钟</option>
            <option value="30m">30 分钟</option>
            <option value="15m">15 分钟</option>
            <option value="5m">5 分钟</option>
            <option value="1m">1 分钟</option>
          </Select>
        </label>
        <label>
          信号逻辑
          <Select
            value={value.match}
            disabled={busy}
            onChange={(e) => update('match', e.target.value as 'all' | 'any')}
          >
            <option value="all">全部条件同时成立</option>
            <option value="any">任一条件成立</option>
          </Select>
        </label>
      </div>
      <p className={form.hint}>
        {value.timeframe === '30m'
          ? '近期 45 个自然日优先读取新浪近期 30 分钟未复权线；更早历史读取 BaoStock 前复权线（实测自 2020-01-02 起）。公开服务无可用性 SLA，缺覆盖或失败时不生成结果；可叠加已完成日线指标，盘中不预读当日未完成全天量。'
          : value.timeframe === '1d'
            ? '日线沿用现有前复权研究来源。'
            : '1/5/15/60 分钟线目前仅接近期、未复权的新浪来源，不可当作长期历史回测数据。'}
      </p>
      {value.conditions.map((item, index) => (
        <div className={form.grid} key={index}>
          <label>
            信号 {index + 1}
            <Select
              value={item.field}
              disabled={busy}
              onChange={(e) =>
                condition(index, {
                  field: e.target.value as ComposableDraft['conditions'][number]['field'],
                })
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
            较前几根变化
            <input
              type="number"
              min={1}
              max={250}
              required
              value={item.lookback}
              disabled={busy}
              onChange={(e) => condition(index, { lookback: Number(e.target.value) })}
            />
          </label>
          <label>
            比较
            <Select
              value={item.comparison}
              disabled={busy}
              onChange={(e) =>
                condition(index, {
                  comparison: e.target.value as ComposableDraft['conditions'][number]['comparison'],
                })
              }
            >
              <option value="gt">大于</option>
              <option value="gte">大于等于</option>
              <option value="lt">小于</option>
              <option value="lte">小于等于</option>
            </Select>
          </label>
          <label>
            变化阈值（%）
            <input
              type="number"
              step="any"
              required
              value={item.percent}
              disabled={busy}
              onChange={(e) => condition(index, { percent: Number(e.target.value) })}
            />
          </label>
          {value.conditions.length > 2 && (
            <button
              type="button"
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
      ))}
      {value.conditions.length < 6 && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            update('conditions', [
              ...value.conditions,
              { field: 'close', comparison: 'gte', lookback: 1, percent: 0 },
            ])
          }
        >
          增加信号条件
        </button>
      )}
      <p className={form.hint}>
        信号按已完成 K 线计算，下一根 K 线开盘买入。比例是实际变化率；100% 表示变为前值两倍。
      </p>
      <label>
        <input
          type="checkbox"
          checked={value.targetEnabled}
          disabled={busy}
          onChange={(e) => update('targetEnabled', e.target.checked)}
        />{' '}
        持仓收益率严格超过目标时退出
      </label>
      {value.targetEnabled && (
        <label>
          目标收益率（%），条件成立后的下一根开盘卖出
          <input
            type="number"
            step="any"
            value={value.targetPercent}
            disabled={busy}
            onChange={(e) => update('targetPercent', Number(e.target.value))}
          />
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={value.floorEnabled}
          disabled={busy}
          onChange={(e) => update('floorEnabled', e.target.checked)}
        />{' '}
        持仓收益率严格低于阈值时退出
      </label>
      {value.floorEnabled && (
        <label>
          最低收益率（%），条件成立后的下一根开盘卖出
          <input
            type="number"
            step="any"
            value={value.floorPercent}
            disabled={busy}
            onChange={(e) => update('floorPercent', Number(e.target.value))}
          />
        </label>
      )}
      <label>
        <input
          type="checkbox"
          checked={value.timeEnabled}
          disabled={busy}
          onChange={(e) => update('timeEnabled', e.target.checked)}
        />{' '}
        达到最长持有 K 线数时，在该根收盘退出
      </label>
      {value.timeEnabled && (
        <label>
          最长持有 K 线数
          <input
            type="number"
            min={1}
            max={500}
            value={value.maxBars}
            disabled={busy}
            onChange={(e) => update('maxBars', Number(e.target.value))}
          />
        </label>
      )}
      <div className={form.grid}>
        <label>
          佣金（基点，买卖各收）
          <input
            type="number"
            min={0}
            max={1000}
            value={value.commissionBps}
            disabled={busy}
            onChange={(e) => update('commissionBps', Number(e.target.value))}
          />
        </label>
        <label>
          卖出税（基点）
          <input
            type="number"
            min={0}
            max={1000}
            value={value.sellTaxBps}
            disabled={busy}
            onChange={(e) => update('sellTaxBps', Number(e.target.value))}
          />
        </label>
        <label>
          滑点（基点，买卖各计）
          <input
            type="number"
            min={0}
            max={1000}
            value={value.slippageBps}
            disabled={busy}
            onChange={(e) => update('slippageBps', Number(e.target.value))}
          />
        </label>
      </div>
      <p className={form.hint}>
        组合策略最多扫描 300
        只已确认证券；未配置佣金、税费和滑点时按零处理，不代表涨跌停或开盘成交量约束已经实现。
      </p>
    </FieldGroup>
  )
}
