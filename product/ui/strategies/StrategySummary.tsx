import { heldPositionCount, instant, pct, type StrategyView } from './model.js'
import { strategyInventory } from './strategy-progress.js'
import local from './StrategySummary.module.css'

export function StrategySummary({ view }: { view: StrategyView }) {
  const inventory = strategyInventory(view)
  const active = inventory.filter((item) => item.strategy.status === 'active').length
  const attention = inventory.filter((item) => item.band === 'attention').length
  const ready = inventory.filter((item) => item.band === 'ready').length
  const waiting = inventory.filter((item) => item.band === 'waiting').length
  const pendingSuggestions =
    view.suggestions?.filter((suggestion) => suggestion.status === 'pending').length ?? 0
  const nextRun = view.automation?.enabled
    ? view.automation.next_at
      ? `下次自动运行 ${instant(view.automation.next_at)}`
      : '后台验证已开启'
    : '后台验证已关闭'

  return (
    <dl className={local.summaryGrid} aria-label="策略验证概览">
      <div className={local.summaryCard}>
        <dt>参与验证</dt>
        <dd>
          {active}
          <small> / {view.strategies.length}</small>
        </dd>
        <p>
          {ready} 项已满门槛 · {waiting} 项积累影子
        </p>
      </div>
      <div className={local.summaryCard}>
        <dt>影子组合</dt>
        <dd>{pct(view.attribution?.overall?.return_pct)}</dd>
        <p>
          {view.attribution?.days_of_data ?? 0} 个共同交易日 · 持仓{' '}
          {heldPositionCount(view.strategy_positions)} 只 · 信号{' '}
          {view.strategy_signals?.length ?? 0} 条
        </p>
      </div>
      <div className={local.summaryCard} data-tone={attention ? 'attention' : undefined}>
        <dt>需要你处理</dt>
        <dd>{attention + pendingSuggestions}</dd>
        <p>
          {attention + pendingSuggestions
            ? `${attention} 项策略状态 · ${pendingSuggestions} 项候选建议`
            : '当前无需手动处理'}
          <small>{nextRun}</small>
        </p>
      </div>
    </dl>
  )
}
