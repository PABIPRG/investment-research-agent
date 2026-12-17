import { useState } from 'react'
import type { Strategy } from './model.js'
import form from '../Form.module.css'
import local from './Strategy.module.css'

export function SignalPolicyForm({
  strategy,
  busy,
  submit,
}: {
  strategy: Strategy
  busy: boolean
  submit: (payload: Record<string, unknown>) => void
}) {
  const [paperTrade, setPaperTrade] = useState(!!strategy.execution_policy?.paper_trade)
  const [notifications, setNotifications] = useState(
    !!strategy.execution_policy?.signal_notifications,
  )
  const [evolutionNotifications, setEvolutionNotifications] = useState(
    !!strategy.execution_policy?.evolution_notifications,
  )
  const [autoApplyEvolution, setAutoApplyEvolution] = useState(
    !!strategy.execution_policy?.auto_apply_evolution,
  )
  return (
    <form
      className={form.form}
      onSubmit={(event) => {
        event.preventDefault()
        submit({
          strategy_id: strategy.id,
          revision: strategy.revision,
          paper_trade: paperTrade,
          signal_notifications: paperTrade && notifications,
          evolution_notifications: evolutionNotifications,
          auto_apply_evolution: evolutionNotifications && autoApplyEvolution,
        })
      }}
    >
      <p>
        <strong>{strategy.name}</strong> · 版本 {strategy.revision}
      </p>
      <div className={local.choiceBox}>
        <div className={local.choiceList}>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={paperTrade}
              disabled={busy}
              onChange={(event) => {
                setPaperTrade(event.target.checked)
                if (!event.target.checked) setNotifications(false)
              }}
            />
            <span>自动更新模拟持仓</span>
          </label>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={notifications}
              disabled={busy || !paperTrade}
              onChange={(event) => setNotifications(event.target.checked)}
            />
            <span>有模拟买卖时，按已设置的方式提醒我</span>
          </label>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={evolutionNotifications}
              disabled={busy}
              onChange={(event) => {
                setEvolutionNotifications(event.target.checked)
                if (!event.target.checked) setAutoApplyEvolution(false)
              }}
            />
            <span>有策略调整时，在火火里提醒我</span>
          </label>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={autoApplyEvolution}
              disabled={busy || !evolutionNotifications}
              onChange={(event) => setAutoApplyEvolution(event.target.checked)}
            />
            <span>允许火火自动调整策略</span>
          </label>
        </div>
        <p className={form.hint}>
          开启自动调整后，火火可以升级策略、添加或解除风险警示、停止跟踪或生成新策略，无需逐次确认。调整提醒只在火火里显示。模拟交易不会下单，也不会改变你的真实持仓。
        </p>
      </div>
      <div className={form.actions}>
        <button data-variant="primary" type="submit" disabled={busy}>
          {busy ? '正在准备预览…' : '预览调整'}
        </button>
      </div>
    </form>
  )
}
