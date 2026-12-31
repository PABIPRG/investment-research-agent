import { backtestExplanation } from './strategy-records.js'
import type { Strategy, Run } from './model.js'
export function explanationFor(report: Strategy['backtest']) {
  const detail = report?.out_of_sample
  if (
    report?.verification_status === 'not_passed' &&
    detail?.n_evaluated > 0 &&
    detail.win_rate_pct == null
  )
    return '样本外的 ' + detail.n_evaluated + ' 笔交易未能计算有效胜率，无法通过胜率要求。'
  return backtestExplanation(report) || String(report?.reason || '')
}
export function grade(report: Strategy['backtest']) {
  if (report?.verification_status === 'passed' && report.thresholds_pass === true) return '达标'
  if (report?.verification_status === 'not_passed') return '未达标'
  if (report?.verification_status === 'insufficient') return '样本不足'
  return '待核实'
}
export function backtestOutcome(
  strategy: Strategy,
  runs: Run[],
  running?: { action: string; status: string },
) {
  if (strategy.universe && !strategy.universe.historical_backtest)
    return { verdict: '不适用', explanation: '当前名单只支持正向模拟' }
  const report = strategy.backtest
  const latest = runs
    .filter((r) => r.action === 'backtest' && r.strategy_id === strategy.id)
    .sort((a, b) => b.created_at - a.created_at)[0]
  if (running?.action === 'backtest')
    return {
      verdict: running.status === 'running' ? '回测中' : '排队中',
      explanation: '完成后将自动更新结果',
    }
  if (latest?.status === 'failed')
    return { verdict: '回测失败', explanation: latest.error || '请查看运行记录' }
  if (latest?.status === 'cancelled') return { verdict: '已取消', explanation: '上次有效报告保留' }
  if (!report?.verification_status && !report?.ran_at && !latest) {
    const state = strategy.verification_status
    if (state === 'passed' || state === 'not_passed')
      return {
        verdict: state === 'passed' ? '达标' : '未达标',
        explanation: '历史结论，未保存完整回测明细。',
      }
    return { verdict: strategy.status === 'candidate' ? '未回测' : '待核实', explanation: '' }
  }
  return { verdict: grade(report), explanation: explanationFor(report) }
}
