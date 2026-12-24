import { ReturnValue } from './ReturnValue.js'
import local from './StrategySummary.module.css'
import { heldPositionCount, type StrategyView } from './model.js'
export function StrategySummary({ view }: { view: StrategyView }) {
  return (
    <details className={local.summary}>
      <summary>
        模拟组合 · 收益 <ReturnValue value={view.attribution?.overall?.return_pct} />
      </summary>
      <p>
        {view.attribution?.days_of_data ?? 0} 个共同交易日 · 持仓{' '}
        {heldPositionCount(view.strategy_positions)} 只 · 信号 {view.strategy_signals?.length ?? 0}{' '}
        条
      </p>
    </details>
  )
}
