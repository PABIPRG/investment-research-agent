import { Select } from '../shared/Select.js'
import { TimePicker } from '../shared/TimePicker.js'
import css from '../Query.module.css'
import { draftNumber, type DraftNumber } from '../shared/draft-number.js'
import {
  operationMetrics,
  semanticCondition,
  type RuleCondition,
  type ContactRule,
} from './contact-rule.js'
const metricNames: Record<string, string> = {
  price: '价格（元/股）',
  change: '涨跌额（元）',
  change_percent: '涨跌幅（%）',
  pct_change: '涨跌幅（%）',
  volume_ratio: '量比',
  turnover: '换手率（%）',
  amount_yi: '成交额（亿元）',
  rsi_14: 'RSI(14)',
  macd_hist: 'MACD 柱',
}
function ConditionEditor({
  value,
  change,
  metrics,
  depth = 0,
}: {
  value: RuleCondition<DraftNumber>
  change: (v: RuleCondition<DraftNumber>) => void
  metrics: string[]
  depth?: number
}) {
  const incompatible = value.type === 'numeric' && !metrics.includes(value.metric)
  return (
    <fieldset>
      <legend>{depth ? '子条件' : '满足什么条件'}</legend>
      <Select
        aria-label="条件类型"
        value={value.type}
        onChange={(e) => {
          const type = e.target.value
          change(
            type === 'semantic'
              ? semanticCondition
              : type === 'numeric'
                ? { type, metric: metrics[0], operator: '>=', threshold: '' }
                : { type: type as 'all' | 'any', conditions: [semanticCondition] },
          )
        }}
      >
        <option value="semantic">有证据的重要变化</option>
        {(metrics.length > 0 || value.type === 'numeric') && (
          <option value="numeric" disabled={!metrics.length}>
            指标达到阈值
          </option>
        )}
        {depth < 4 && (
          <>
            <option value="all">以下条件全部满足</option>
            <option value="any">以下任一条件满足</option>
          </>
        )}
      </Select>
      {incompatible && value.type === 'numeric' && (
        <p role="alert" className={css.note}>
          当前资料不支持「{metricNames[value.metric] || value.metric}」。
          {metrics.length ? '请重新选择指标并填写阈值。' : '请更换条件类型或研究资料。'}
        </p>
      )}
      {value.type === 'numeric' && metrics.length > 0 && (
        <div className={css.actions}>
          <label>
            指标
            <Select
              value={incompatible ? '' : value.metric}
              onChange={(e) => {
                if (e.target.value !== value.metric)
                  change({ ...value, metric: e.target.value, threshold: '' })
              }}
            >
              {incompatible && (
                <option value="" disabled>
                  请选择指标
                </option>
              )}
              {metrics.map((m) => (
                <option key={m} value={m}>
                  {metricNames[m]}
                </option>
              ))}
            </Select>
          </label>
          <label>
            比较
            <Select
              value={value.operator}
              onChange={(e) => change({ ...value, operator: e.target.value })}
            >
              {['>=', '>', '<=', '<', '==', '!='].map((op) => (
                <option key={op}>{op}</option>
              ))}
            </Select>
          </label>
          <label>
            阈值
            <input
              type="number"
              step="any"
              required
              disabled={incompatible}
              placeholder={incompatible ? '先选择指标' : '请输入阈值'}
              value={incompatible ? '' : value.threshold}
              onChange={(e) => change({ ...value, threshold: draftNumber(e.currentTarget) })}
            />
          </label>
        </div>
      )}
      {'conditions' in value && (
        <>
          {value.conditions.map((child, i) => (
            <div key={i}>
              <ConditionEditor
                value={child}
                metrics={metrics}
                depth={depth + 1}
                change={(v) =>
                  change({
                    ...value,
                    conditions: value.conditions.map((c, n) => (n === i ? v : c)),
                  })
                }
              />
              {value.conditions.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    change({ ...value, conditions: value.conditions.filter((_, n) => n !== i) })
                  }
                >
                  移除此条件
                </button>
              )}
            </div>
          ))}
          {value.conditions.length < 8 && (
            <button
              type="button"
              onClick={() =>
                change({ ...value, conditions: [...value.conditions, semanticCondition] })
              }
            >
              添加条件
            </button>
          )}
        </>
      )}
    </fieldset>
  )
}
export function ContactRuleEditor({
  value,
  change,
  operation,
}: {
  value: ContactRule<DraftNumber>
  change: (v: ContactRule<DraftNumber>) => void
  operation: string
}) {
  const metrics = operationMetrics(operation)
  const conditional = ['condition', 'periodic_check'].includes(value.mode)
  return (
    <>
      <label>
        联系方式
        <Select
          value={value.mode}
          onChange={(e) => {
            const mode = e.target.value as ContactRule['mode']
            change({
              mode,
              ...(['condition', 'periodic_check'].includes(mode)
                ? { condition: value.condition || semanticCondition }
                : {}),
              ...(mode === 'condition'
                ? {}
                : {
                    time: value.time || '15:30',
                    trading_days_only: value.trading_days_only ?? true,
                  }),
              notify_on: value.notify_on || 'transition',
              cooldown_minutes: value.cooldown_minutes === '' ? 60 : (value.cooldown_minutes ?? 60),
            })
          }}
        >
          <option value="condition">条件满足时联系</option>
          <option value="periodic_check">按时检查，满足条件才联系</option>
          <option value="scheduled_delivery">按时交付研究结果</option>
          <option value="due_reminder">到时直接提醒</option>
        </Select>
      </label>
      {conditional && (
        <ConditionEditor
          value={value.condition || semanticCondition}
          metrics={metrics}
          change={(condition) => change({ ...value, condition })}
        />
      )}
      {value.mode !== 'condition' && (
        <div className={css.actions}>
          <label>
            每日时间（北京时间）
            <TimePicker
              required
              value={value.time || '15:30'}
              onChange={(time) => change({ ...value, time })}
            />
          </label>
          <label className={css.checkLabel}>
            <input
              type="checkbox"
              checked={value.trading_days_only || false}
              onChange={(e) => change({ ...value, trading_days_only: e.target.checked })}
            />
            仅交易日提醒（节假日不确定时暂缓）
          </label>
        </div>
      )}
      {conditional && (
        <div className={css.actions}>
          <label>
            提醒时机
            <Select
              value={value.notify_on || 'transition'}
              onChange={(e) => change({ ...value, notify_on: e.target.value })}
            >
              <option value="transition">刚达到条件时提醒</option>
              <option value="first_entry">仅首次满足</option>
              <option value="reentry">再次满足时</option>
              <option value="level">持续满足时按间隔提醒</option>
            </Select>
          </label>
          <label>
            最短联系间隔（分钟）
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
      )}
      {value.mode === 'scheduled_delivery' && <p className={css.note}>定时交付会调用模型研究。</p>}
    </>
  )
}
