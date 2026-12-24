import { strategyStopFact } from './strategy-records.js'
import { evolutionActionLabel } from './strategy-preview.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import { runLabels } from './model.js'

import {
  adjustmentExplanation,
  isChild,
  isRecovery,
  performance,
  type Adjustment,
} from './strategy-adjustment.js'
export type EvolutionEvent = {
  id: string
  created_at: number
  status: string
  action: string
  error?: string
  note?: string
  changed: boolean
  automatic: boolean
  actions: Adjustment[]
}
export type EvolutionPage = {
  strategy_id: string
  page: number
  page_size: number
  changes_only: boolean
  total: number
  changed_total: number
  events: EvolutionEvent[]
}

export function evolutionCopy(event: EvolutionEvent) {
  const { actions, changed, status, note, error } = event
  const action = actions.find((a) => !isChild(a))
  const childIds = [...new Set(actions.flatMap((a) => (isChild(a) && a.sid ? [a.sid] : [])))]
  const empty = { childIds: [] as string[] }
  if (status !== 'completed') {
    const task = event.action === 'apply' ? '这次调整' : '评估'
    return {
      ...empty,
      title: task + (runLabels[status] || '结果待核对'),
      detail: error || note || '可以到「策略规则」查看近期操作记录。',
    }
  }
  if (!actions.length)
    return {
      ...empty,
      title: '这次没有调整',
      detail: note || '',
    }
  if (!changed)
    return {
      ...empty,
      title: '这次建议没有生效',
      detail: '当时建议' + [...new Set(actions.map(evolutionActionLabel))].join('、') + '。',
    }
  const result = performance(action?.nav)
  const newStrategies = childIds.length ? `生成了 ${childIds.length} 条新策略` : ''
  let title = ''
  let detail = action?.reason || ''
  if (action?.type === 'promote') {
    if (isRecovery(action)) {
      title = '风险警示已解除'
      detail = result ? `${result}，通过了评估，继续跟踪。` : '通过了评估，继续跟踪。'
    } else {
      title = action.clears_warning ? '已升级并解除风险警示' : '已升级'
      detail = (result ? result + '，' : '') + '通过了这次评估。原策略的买卖规则不变，继续跟踪。'
    }
  } else if (action?.type === 'demote') {
    title = '触发风险警示'
    detail = (result ? result + '，' : '') + '达到了警示条件。保留原来的模拟记录，继续跟踪。'
  } else if (action?.type === 'retire') {
    title = '已被淘汰，停止跟踪'
    detail = adjustmentExplanation(action).why + '历史记录仍可查看。'
  }
  return {
    title: [title, newStrategies].filter(Boolean).join('，') || '调整已生效',
    detail:
      detail || (newStrategies ? '新策略需要分别回测。' : '可以到「策略规则」查看近期操作记录。'),
    childIds,
  }
}

/** Only the event's own return and new children belong to its summary. */
export function recentEvolution(
  item: StrategyInventoryItem,
  event: EvolutionEvent | undefined,
  scheduled: boolean,
) {
  if (item.band === 'candidate')
    return item.strategy.universe ? item.statusText : '先完成回测，才能开始跟踪。'
  if (item.band === 'stopped') {
    const reason = strategyStopFact(item.strategy)
    return reason === 'manual'
      ? '已手动停止跟踪。'
      : reason === 'eliminated'
        ? '已被淘汰，停止跟踪。'
        : '已停止跟踪。'
  }
  if (item.band !== 'tracking') return item.statusText
  if (event) {
    if (event.status === 'completed' && !event.changed && !event.actions.length && event.note)
      return item.progress.remainingShadowDays > 0
        ? `再跟踪 ${item.progress.remainingShadowDays} 个交易日就能评估。`
        : '上次评估未调整策略，继续跟踪。'
    if (event.status !== 'completed') return evolutionCopy(event).title + '。'
    const action = event.actions.find((a) => !isChild(a))
    if (!event.changed)
      return event.actions.length ? '上次的调整建议没有生效。' : '这次评估没有调整策略，继续跟踪。'
    if (action?.type === 'demote' && item.riskWarning && action.sid === item.strategy.id) {
      const result = performance(action.nav)
      return (
        (result ? result + '，' : '已添加风险警示，') +
        (scheduled ? '继续按原计划跟踪。' : '继续模拟跟踪。')
      )
    }
    if (
      action?.type === 'promote' &&
      action.sid === item.strategy.id &&
      item.upgraded &&
      !item.riskWarning
    )
      return isRecovery(action) ? '风险警示已解除，继续跟踪。' : evolutionCopy(event).title + '。'
    if (!action && event.actions.length) return evolutionCopy(event).title + '。'
  }
  if (item.riskWarning) return '保留原来的模拟记录，继续跟踪。'
  if (item.upgraded) return '已升级，继续跟踪。'
  if (item.progress.remainingShadowDays > 0)
    return `再跟踪 ${item.progress.remainingShadowDays} 个交易日就能评估。`
  return item.nextAction === 'records'
    ? '已满足评估条件，等待后台评估。'
    : '已满足评估条件，可以评估了。'
}
