import form from '../Form.module.css'
import local from './Strategy.module.css'

export function StrategyPolicyFields({
  busy,
  simulationOnly = false,
}: {
  busy: boolean
  simulationOnly?: boolean
}) {
  return (
    <div className={local.choiceBox}>
      <div className={local.choiceGrid}>
        <label className={form.choice}>
          <input name="paper_trade" type="checkbox" defaultChecked disabled={busy} />
          <span>自动更新模拟持仓</span>
        </label>
        <label className={form.choice}>
          <input name="signal_notifications" type="checkbox" defaultChecked disabled={busy} />
          <span>有模拟买卖时，按已设置的方式提醒我</span>
        </label>
        {!simulationOnly && (
          <>
            <label className={form.choice}>
              <input
                name="evolution_notifications"
                type="checkbox"
                defaultChecked
                disabled={busy}
              />
              <span>有策略调整时，在火火里提醒我</span>
            </label>
            <label className={form.choice}>
              <input name="auto_apply_evolution" type="checkbox" defaultChecked disabled={busy} />
              <span>允许火火自动调整策略</span>
            </label>
          </>
        )}
      </div>
      <p className={form.hint}>
        {simulationOnly
          ? '绑定资料源并确认模拟起点后，才会开始跟踪。'
          : '开启自动调整后，火火可以升级策略、添加或解除风险警示、停止跟踪或生成新策略，无需逐次确认。调整提醒只在火火里显示。'}
        模拟交易不会下单，也不会改变你的真实持仓。
      </p>
    </div>
  )
}
