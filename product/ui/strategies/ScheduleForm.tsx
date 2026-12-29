import { useState } from 'react'
import { MAX_LOOKBACK_DAYS } from '../../strategy-limits.js'
import type { Strategy, StrategySchedule } from './model.js'
import form from '../Form.module.css'
import css from '../Business.module.css'
import { FieldGroup } from '../shared/FieldGroup.js'
import { TimePicker } from '../shared/TimePicker.js'
import { draftNumber, type DraftNumber } from '../shared/draft-number.js'
type ScheduleDraft = Omit<StrategySchedule, 'retest_days' | 'lookback_days'> & {
  retest_days: DraftNumber
  lookback_days: DraftNumber
}
export function ScheduleForm({
  initial,
  backtestsOnly = false,
  strategies,
  busy,
  submit,
}: {
  initial: StrategySchedule
  backtestsOnly?: boolean
  strategies: Strategy[]
  busy: boolean
  submit: (value: StrategySchedule) => void
}) {
  const [value, setValue] = useState<ScheduleDraft>(initial)
  const eligible = strategies.filter(
    (s) => !['retired', 'rejected'].includes(s.status) && s.evolve?.state !== 'retired',
  )
  const change = <K extends keyof ScheduleDraft>(key: K, next: ScheduleDraft[K]) =>
    setValue((v) => ({ ...v, [key]: next }))
  return (
    <form
      className={form.form}
      onSubmit={(e) => {
        e.preventDefault()
        // 用户清空天数后关闭后台验证，隐藏的输入框不会参与原生校验。
        const { retest_days, lookback_days } = value
        if (value.enabled && (retest_days === '' || lookback_days === '')) return
        submit({
          ...value,
          retest_days: retest_days === '' ? initial.retest_days : retest_days,
          lookback_days: lookback_days === '' ? initial.lookback_days : lookback_days,
        })
      }}
    >
      <label className={form.choice}>
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={busy}
          onChange={(e) => change('enabled', e.target.checked)}
        />
        启用后台验证
      </label>
      <p className={css.note}>关闭后会取消未开始的任务，正在进行的任务结果也不会再写入。</p>
      {value.enabled && (
        <>
          <FieldGroup title="验证范围">
            <fieldset disabled={busy}>
              {eligible.map((s) => (
                <label className={form.choice} key={s.id}>
                  <input
                    type="checkbox"
                    checked={value.strategy_ids.includes(s.id)}
                    onChange={(e) =>
                      change(
                        'strategy_ids',
                        e.target.checked
                          ? [...value.strategy_ids, s.id]
                          : value.strategy_ids.filter((id) => id !== s.id),
                      )
                    }
                  />
                  {s.name} · {s.securities.map((x) => x.name).join('、')}
                </label>
              ))}
              {!eligible.length && (
                <p>{backtestsOnly ? '请先保存一条可回测策略。' : '保存的策略会自动加入。'}</p>
              )}
            </fieldset>
          </FieldGroup>
          {backtestsOnly ? (
            <FieldGroup title="定期回测">
              <label className={form.choice}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={value.actions.includes('shadow')}
                  onChange={(e) =>
                    change('actions', e.target.checked ? ['backtest', 'shadow'] : ['backtest'])
                  }
                />
                收盘后更新已确认起点的模拟记录
              </label>
              <p>移出会解除该策略的来源约定。新加入或调整时间与样本后，请重新确认资料源。</p>
            </FieldGroup>
          ) : (
            <FieldGroup title="验证动作">
              <fieldset disabled={busy}>
                {(
                  [
                    ['backtest', '定期回测'],
                    ['shadow', '更新影子验证'],
                    ['evolve', '生成并执行演进结果'],
                  ] as const
                ).map(([key, name]) => (
                  <label className={form.choice} key={key}>
                    <input
                      type="checkbox"
                      checked={value.actions.includes(key)}
                      onChange={(e) =>
                        change(
                          'actions',
                          e.target.checked
                            ? [...value.actions, key]
                            : value.actions.filter((a) => a !== key),
                        )
                      }
                    />
                    {name}
                  </label>
                ))}
              </fieldset>
            </FieldGroup>
          )}
          <FieldGroup title="执行时间与样本">
            <div className={form.grid}>
              <label>
                工作日执行时间（北京时间）
                <TimePicker
                  required
                  min="16:00"
                  max="23:59"
                  value={value.daily_time}
                  disabled={busy}
                  onChange={(next) => change('daily_time', next)}
                />
              </label>
              <label>
                回测间隔（天）
                <input
                  type="number"
                  required
                  min={1}
                  max={365}
                  value={value.retest_days}
                  disabled={busy}
                  onChange={(e) => change('retest_days', draftNumber(e.currentTarget))}
                />
              </label>
            </div>
            <label>
              回测样本长度（40–{MAX_LOOKBACK_DAYS} 个自然日，最多 7 年）
              <input
                type="number"
                required
                min={40}
                max={MAX_LOOKBACK_DAYS}
                value={value.lookback_days}
                disabled={busy}
                onChange={(e) => change('lookback_days', draftNumber(e.currentTarget))}
              />
            </label>
          </FieldGroup>
          {!backtestsOnly && (
            <FieldGroup title="候选建议" hint="建议只进入候选记录，应用时仍需你确认。">
              <label className={form.choice}>
                <input
                  type="checkbox"
                  checked={value.event_candidates}
                  disabled={busy}
                  onChange={(e) => change('event_candidates', e.target.checked)}
                />
                按上述时间读取范围内证券新闻，生成候选建议（最多 20 只）
              </label>
              <label className={form.choice}>
                <input
                  type="checkbox"
                  checked={value.archive_recall}
                  disabled={busy}
                  onChange={(e) => change('archive_recall', e.target.checked)}
                />
                市场环境匹配时，建议召回范围内的归档策略
              </label>
            </FieldGroup>
          )}
        </>
      )}
      <div className={form.actions}>
        <button
          data-variant="primary"
          type="submit"
          disabled={
            busy ||
            (value.enabled &&
              ((!value.strategy_ids.length && (backtestsOnly || eligible.length > 0)) ||
                !value.actions.length))
          }
        >
          预览后台约定
        </button>
      </div>
    </form>
  )
}
