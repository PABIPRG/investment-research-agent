import { isIndexScope } from '../../index-alert.js'
import { detailProgress } from './detail-model.js'
import { sourceProblem, type MandateView } from './model.js'
import { nextTrigger } from './triggers.js'

type Situation = {
  title: string
  short?: string
  detail?: string
  sourceAction?: '选择资料源' | '更换资料源'
  warning?: boolean
  showFailure?: boolean
}

export function currentFailure(item: MandateView) {
  const failure = item.failure_handling
  if (
    item.mandate.status === 'tracking' &&
    failure &&
    failure.mandate_id === item.mandate.mandate_id &&
    failure.mandate_revision === item.mandate.current_revision &&
    failure.generation === item.generation
  )
    return failure
}

function pendingWatch(item: MandateView) {
  return item.t_trade?.watches?.find(
    (w) => w.mandate_id && ['waiting_for_binding', 'blocked'].includes(w.status),
  )
}

function needsAction(item: MandateView) {
  if (item.mandate.status === 'pending_requirements') return true
  if (item.mandate.status !== 'tracking') return false
  const failure = currentFailure(item)
  return (
    !!item.monitoring?.status ||
    (failure?.responsibility === 'user' && !failure.recovering) ||
    !!pendingWatch(item) ||
    [
      'position_cost_unknown',
      'position_config_changed',
      'position_holding_missing',
      'position_plan_modified',
    ].includes(item.position_risk?.reason || '')
  )
}

// This is a local filter over existing business states, never a new mandate status.
export function matchesStatus(item: MandateView, filter: string) {
  return filter === 'needs_action'
    ? needsAction(item)
    : filter === 'all' || item.mandate.status === filter
}

/** Preserve the server's order within each group. */
export function mandatePriority(item: MandateView, situation: Situation) {
  if (needsAction(item)) return 0
  if (situation.warning) return 1
  if (item.mandate.status === 'paused') return 3
  if (item.mandate.status === 'ended') return 4
  return 2
}

export function mandateSituation(item: MandateView, progress = detailProgress(item)): Situation {
  const status = item.mandate.status
  if (status === 'paused')
    return { title: '已暂停', detail: '暂停期间不会发起新的检查或提醒。恢复后再按约定跟进。' }
  if (status === 'ended')
    return { title: '已结束', detail: '不再跟进这项委托，之前的记录和资料仍可查看。' }
  if (status === 'pending_requirements')
    return {
      title: '待补充',
      detail: '请补充研究范围和提醒条件，确认后再开始跟进。',
      warning: true,
    }
  if (status !== 'tracking') return { title: '委托状态待核对' }
  const check = item.execution_mode === 'program_price'
  const index = isIndexScope(item.revision.scope)
  const checking = index ? '检查指数点位' : check ? '检查股价' : '继续跟进'
  const source = item.monitoring?.status
  if (source) {
    const missing = source === 'waiting_for_binding'
    const waiting = index ? '尚未开始核对点位' : check ? '尚未开始查价' : '尚未开始研究'
    return {
      title: missing ? (check ? '请先选择行情来源' : '请先选择资料源') : '当前资料源不可用',
      short: missing ? (progress.latest ? '等待确认来源' : waiting) : '资料源不可用',
      detail: missing
        ? '委托已保存。确认资料源后，火火才能' + checking + '。'
        : '请核对资料源的连接和使用范围，或改用其他可用来源。',
      sourceAction: item.source_agreement?.key
        ? missing
          ? '选择资料源'
          : '更换资料源'
        : undefined,
      warning: true,
    }
  }
  if (item.position_risk?.reason && progress.risk)
    return { ...progress.risk, warning: item.position_risk.reason !== 'position_target_consumed' }
  const watch = pendingWatch(item)
  if (watch)
    return {
      title: watch.status === 'blocked' ? '做 T 观察的资料源不可用' : '做 T 观察还需要选择资料源',
      detail: '请在下方核对这次观察的行情来源。',
      warning: true,
    }
  const { latest, monitoring } = progress
  const failure = currentFailure(item)
  if (failure?.responsibility === 'user' && !failure.recovering)
    return {
      title: latest?.status === 'interrupted' ? '最近一次已中断' : '最近一次未完成',
      short: failure.reason,
      showFailure: true,
      warning: true,
    }
  if (monitoring) {
    if (item.monitoring.state === 'calendar_unavailable')
      return {
        title: index ? '暂时无法核对指数点位' : check ? '暂时无法判断是否到价' : '暂时无法检查行情',
        short: check && !index ? '暂时无法查价' : undefined,
        detail:
          '交易日历暂不可用。确认开市后，火火会自动继续' +
          (index ? '核对点位' : check ? '查价' : '检查行情') +
          '，无需重设委托。',
        warning: true,
      }
    return { title: monitoring.title, detail: monitoring.detail, warning: monitoring.attention }
  }
  if (latest?.status === 'running')
    return {
      title: check ? '正在核对行情' : '正在研究',
      detail: '完成后可在记录中查看结果和依据。',
    }
  const problem = sourceProblem(item)
  if (problem)
    return { title: check ? '行情暂时无法核实' : '资料检查未完成', detail: problem, warning: true }
  if (latest?.status === 'failed' || latest?.status === 'interrupted' || failure) {
    return {
      title: latest?.status === 'interrupted' ? '最近一次已中断' : '最近一次未完成',
      detail: failure ? undefined : '请查看这次记录，核对未完成的原因。',
      showFailure: !!failure,
      warning: true,
    }
  }
  if (latest?.status === 'queued')
    return { title: check ? '等待检查行情' : '等待研究', detail: '这次任务已排队，尚未开始。' }
  const mode = item.effective_rule?.mode || item.revision.contact_policy?.mode
  const scheduled = mode && mode !== 'condition'
  if (!scheduled && item.monitoring?.enabled === false)
    return { title: '尚未开始自动跟进', detail: item.monitoring.detail }
  if (!latest) {
    if (scheduled) return { title: nextTrigger(item) }
    if (check)
      return {
        title: index ? '等待首次核对点位' : '等待首次查价',
        detail: '收到有效行情后才能判断是否满足提醒条件。',
      }
    return {
      title: '等待首次研究',
      detail: item.monitoring?.enabled
        ? '有了第一份研究结果后，可以在研究记录里查看。'
        : nextTrigger(item),
    }
  }
  if (check && latest.status === 'succeeded' && !progress.hasPriceResult) {
    return { title: '上次检查已完成', detail: '这次是否满足提醒条件，请查看检查记录。' }
  }
  return { title: progress.title, detail: progress.detail }
}
