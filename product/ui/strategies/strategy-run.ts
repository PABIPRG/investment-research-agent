import { actionLabels, runLabels, type Run } from './model.js'
import {
  adjustmentExplanation,
  adjustmentResult,
  isChild,
  performance,
  type Adjustment,
} from './strategy-adjustment.js'
import { backtestConclusion, backtestExplanation } from './strategy-records.js'
import { evolutionActionLabel } from './strategy-preview.js'

export function marketCoverage(gaps?: { status?: string; missing_sessions?: string[] }) {
  const missing = gaps?.missing_sessions?.length
  if (gaps?.status === 'partial')
    return missing ? `有 ${missing} 个交易日缺少行情，可能是停牌或数据缺失` : '部分交易日缺少行情'
  if (gaps?.status === 'complete' && !missing) return '交易日行情齐全'
  return '无法确认每个交易日是否都有行情'
}
export function marketWindow(source: { actual_window?: string[]; bars?: number }) {
  const range = source.actual_window?.join(' 至 ')
  const count = Number.isFinite(source.bars) ? '共 ' + source.bars + ' 天' : ''
  const text = [range, count].filter(Boolean).join('，')
  return text ? text + '。' : ''
}
export function priceAdjustment(value?: string) {
  return (
    ({ none: '未复权', qfq: '前复权', hfq: '后复权' } as Record<string, string>)[value ?? ''] ??
    '复权方式未知'
  )
}
export function dataOrigin(mode?: string[] | string) {
  const values = Array.isArray(mode) ? mode : [mode]
  if (values.includes('controlled')) return values.length > 1 ? '含模拟行情' : '模拟行情'
  if (values.length && values.every((v) => v === 'real')) return '历史行情'
  return '行情类型未记录'
}
const evolutionOf = (r: Run) => r.result?.evolution ?? r.result
function related(r: Run, sid: string) {
  const list: Adjustment[] = evolutionOf(r)?.actions ?? []
  return list.filter((a) =>
    isChild(a) ? a.parent === sid || a.parent_b === sid || a.parents?.includes(sid) : a.sid === sid,
  )
}
function confirmed(r: Run) {
  const event = evolutionOf(r)
  return (
    ['evolve', 'apply'].includes(r.action) &&
    r.status === 'completed' &&
    typeof event?.preview_token === 'string' &&
    !!event.preview_token &&
    (event.applied === true || r.result?.evolution_auto_apply?.applied === true)
  )
}
function nameChanges(list: Adjustment[]) {
  return [...new Set(list.map(evolutionActionLabel))].join('、')
}
// The snapshot contains only the 30 most recent operations across all strategies.
// Absence of a matching receipt says nothing about whether a proposal is still open.
function assessment(r: Run, sid: string, history: readonly Run[]) {
  const event = evolutionOf(r)
  const actions = related(r, sid)
  const applied = confirmed(r)
  const auto = r.result?.evolution_auto_apply?.applied === true
  if (!actions.length) {
    if (event?.actions?.some((a: Adjustment) => isChild(a) && a.sid === sid)) {
      return {
        title: applied ? '生成了这条策略' : '评估时提出生成这条策略',
        detail: '新策略需要单独回测。',
      }
    }
    if (r.strategy_id === 'strategy_pool')
      return r.action === 'apply'
        ? { title: '已完成本轮调整', detail: '这次没有调整这条策略。' }
        : { title: '已完成本轮评估', detail: '这次没有给这条策略提出调整建议。' }
    if (r.action === 'apply')
      return { title: '调整操作已完成', detail: '这条记录没有列出本策略的具体变化。' }
    return {
      title: '已完成评估',
      detail: event?.data_note || '这次评估没有给这条策略提出调整建议。',
    }
  }
  const later =
    !applied &&
    history.some(
      (other) =>
        other !== r &&
        confirmed(other) &&
        evolutionOf(other).preview_token === event.preview_token &&
        related(other, sid).length > 0,
    )
  const verb = applied ? (auto ? '已自动' : '已') : '评估后建议'
  const title = verb + nameChanges(actions)
  const why = actions.map((a) => adjustmentExplanation(a).why).join('')
  const result = applied
    ? actions.map(adjustmentResult).join('')
    : later
      ? '这次建议后来已生效。'
      : ''
  return { title, detail: applied && r.action === 'apply' ? result : why + result }
}

export function operationSummary(r: Run, sid: string, history: readonly Run[]) {
  const action = actionLabels[r.action] ?? '策略操作'
  if (r.status !== 'completed')
    return {
      title: action + ' · ' + (runLabels[r.status] ?? '暂时无法确认结果'),
      detail:
        r.error ||
        r.result?.skipped ||
        (r.status === 'interrupted' ? '处理时服务中断，请先刷新查看结果。' : ''),
    }
  if (r.action === 'evolve' || r.action === 'apply') return assessment(r, sid, history)
  const report = r.result?.backtest
  if (report)
    return {
      title: '回测完成 · ' + backtestConclusion(report.verification_status),
      detail: backtestExplanation(report),
    }
  const snapshot = r.result?.snapshot
  if (snapshot) {
    const result = performance(snapshot.nav)
    const date = snapshot.track_from ? '从 ' + snapshot.track_from + ' 开始计算。' : ''
    const unknown =
      r.result?.regime_record?.regime === 'unknown' ? '暂时无法判断市场环境，已继续模拟跟踪。' : ''
    return {
      title: '已更新模拟跟踪',
      detail: (result ? '更新时' + result + '。' : '') + date + unknown,
    }
  }
  const completed: Record<string, string> = {
    create: '已保存策略',
    retire: '已停止跟踪',
    signal_policy: '已更新跟踪设置',
    accept_suggestion: '已保存为待回测策略',
  }
  return { title: completed[r.action] ?? action + ' · 已完成', detail: r.result?.skipped || '' }
}
