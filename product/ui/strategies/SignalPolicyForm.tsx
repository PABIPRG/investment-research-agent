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
            <span>自动更新策略研究持仓</span>
          </label>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={notifications}
              disabled={busy || !paperTrade}
              onChange={(event) => setNotifications(event.target.checked)}
            />
            <span>买卖信号按当前提醒渠道通知</span>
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
            <span>自进化结果保留为应用内通知</span>
          </label>
          <label className={form.choice}>
            <input
              type="checkbox"
              checked={autoApplyEvolution}
              disabled={busy || !evolutionNotifications}
              onChange={(event) => setAutoApplyEvolution(event.target.checked)}
            />
            <span>自动应用升级、降级、退休和衍生结果</span>
          </label>
        </div>
        <p className={form.hint}>
          自进化通知不外发；自动应用只修改策略自己的研究状态与候选，不触碰真实持仓、实际成交和券商账户，也不会自动下单。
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
