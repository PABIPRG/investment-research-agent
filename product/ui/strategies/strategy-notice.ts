import { grade, explanationFor } from './backtest-outcome.js'
import { actionLabels, type StrategySignal } from './model.js'
export function resultNotice(result: any, action: string) {
  const { run } = result
  if (run.status === 'skipped') return run.result?.skipped || '这次跳过了计算。'
  if (run.status === 'cancelled') return '本次操作已取消。'
  if (run.status !== 'completed')
    return [actionLabels[action] + '未完成。', run.error, '请先刷新，查看近期操作记录。']
      .filter(Boolean)
      .join('')
  if (action === 'delete') return '已删除策略，停止后台跟踪并清理了相关模拟数据。'
  if (action === 'retire') return '已停止跟踪，之前的记录仍可查看。'
  if (result.evolution_auto_apply?.applied === true) {
    const count = result.evolution_auto_apply.action_count
    return Number.isInteger(count)
      ? `这次评估有 ${count} 项调整已自动生效。`
      : '这次评估的调整已自动生效。'
  }
  if (action === 'apply')
    return result.evolution?.applied === true
      ? '调整已生效，可在进化记录中查看。'
      : '已处理这次调整，请在进化记录中核对结果。'
  if (result.evolution) {
    if (result.evolution.actions?.length)
      return '评估完成，有新的调整建议。你可以先查看详情，再决定是否采纳。'
    return result.evolution.data_note || '评估完成，这次没有新的调整建议。'
  }
  if (result.backtest)
    return [
      '历史回测完成 · ' + grade(result.backtest),
      explanationFor(result.backtest),
      result.shadow_job ? '影子验证已排队' : '',
    ]
      .filter(Boolean)
      .join('。')
  if (action === 'shadow') {
    const signals = result.signal_loop?.signals ?? []
    const counts = ['buy', 'sell']
      .map((side) => {
        const n = signals.filter((s: StrategySignal) => s.side === side).length
        return n ? (side === 'buy' ? '买入' : '卖出') + ' ' + n + ' 笔' : ''
      })
      .filter(Boolean)
    return counts.length
      ? '已更新模拟跟踪。本次模拟' + counts.join('，') + '。'
      : '已更新模拟跟踪。'
  }
  if (action === 'create' || action === 'accept_suggestion') {
    const bind = result.source_bind
    if (bind?.status === 'failed' || bind?.status === 'changed' || bind?.status === 'skipped')
      return '已保存策略，但资料源尚未确认。' + (bind.reason || '请在策略列表中处理。')
    if (result.strategy?.universe) {
      if (result.strategy.universe.historical_backtest)
        return '已保存策略，可以在名单有效期内回测。'
      return bind?.status === 'bound'
        ? '已保存策略并已确认资料源。确认模拟起点后，将跟踪名单确定后的行情。'
        : '已保存策略。确认资料源和模拟起点后，将开始跟踪名单确定后的行情。'
    }
    if (bind?.status === 'bound')
      return '已保存策略，并确认了推荐资料源。下一步可以用历史行情回测。'
    return '已保存策略，下一步可以用历史行情回测。'
  }
  if (action === 'signal_policy') return '已保存这条策略的跟踪设置。'
  return (actionLabels[action] ?? '操作') + '已完成。'
}
