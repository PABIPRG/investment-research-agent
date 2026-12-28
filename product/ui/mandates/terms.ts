import { isIndexScope } from '../../index-alert.js'
import { channelLabels } from '../../notification-channels.js'
import { metrics, operators, type RuleCondition } from './contact-rule.js'
import { detailScope } from './detail-model.js'
import type { MandateView } from './model.js'

// Only describe the confirmed rule. Never infer thresholds from a goal or evaluate prices here.
function describe(
  condition: RuleCondition | undefined,
  item: MandateView,
  nested = false,
): string | undefined {
  if (!condition) return
  if (condition.type === 'numeric') {
    const { metric, operator, threshold } = condition
    if (
      !Object.hasOwn(metrics, metric) ||
      !Object.hasOwn(operators, operator) ||
      !Number.isFinite(threshold)
    )
      return
    const scope = item.revision.scope
    if (metric === 'price' && isIndexScope(scope))
      return '指数点位' + operators[operator] + ' ' + threshold + ' 点'
    const [name, unit] = metrics[metric]
    const label = metric === 'price' && scope.entity_id.startsWith('FUND:') ? '价格' : name
    return label + operators[operator] + ' ' + threshold + unit
  }
  if (condition.type === 'semantic') {
    const claim = condition.claim === 'notable_change' ? '出现有依据的重要变化' : condition.claim
    if (!claim) return
    const confidence = condition.min_confidence
    return (
      (condition.expected === 'unmet' ? '有依据否定「' + claim + '」' : claim) +
      (confidence == null ? '' : '（把握度不低于 ' + confidence + '）')
    )
  }
  if (!['all', 'any'].includes(condition.type) || !condition.conditions?.length) return
  const parts = condition.conditions.map((c) => describe(c, item, true))
  if (parts.some((p) => !p)) return
  const joined = parts.join(condition.type === 'all' ? ' 且 ' : ' 或 ')
  return nested ? '（' + joined + '）' : joined
}

function topic(item: MandateView) {
  if (isIndexScope(item.revision.scope)) return '指数提醒'
  if (item.position_risk?.kind === 'stop_loss') return '止损提醒'
  if (item.position_risk?.kind === 'take_profit') return '止盈提醒'
  if (item.t_trade?.kind === 'low_buy') return '低吸提醒'
  if (item.t_trade?.kind === 't_watch') return '做 T 观察'
  if (item.execution_mode === 'program_price') return '股价提醒'
  if (item.effective_rule?.mode === 'due_reminder') return '到时提醒'
  return detailScope(item)
}

function scheduleText(item: MandateView) {
  const rule = item.effective_rule
  if (!rule || rule.mode === 'condition') return
  const schedule = item.revision.contact_policy?.schedule
  // An old non-daily schedule can have a time too. Keep the original recurrence and zone.
  if (
    !rule.time ||
    (schedule &&
      (schedule.timezone !== 'Asia/Shanghai' || !/^\d+ \d+ \* \* \*$/.test(schedule.cron || ''))) ||
    (!schedule && item.contact_rule_description?.includes(' · 日程 '))
  ) {
    return item.contact_rule_description || '日程待核对'
  }
  return (rule.trading_days_only ? '每个交易日 ' : '每日 ') + rule.time + '（北京时间）'
}

function repetition(item: MandateView) {
  const rule = item.effective_rule
  if (!rule || !['condition', 'periodic_check'].includes(rule.mode)) return
  const text: Record<string, string> = {
    transition: '首次满足或重新满足时提醒，持续满足不重复',
    reentry: '首次满足不提醒，离开后再次满足才提醒',
    level: '每次满足条件时提醒',
  }
  const timing = text[rule.notify_on || '']
  if (!timing) return
  const minutes = rule.cooldown_minutes
  return timing + (minutes ? '，间隔至少 ' + minutes + ' 分钟' : '')
}

export function mandateTerms(item: MandateView) {
  const rule = item.effective_rule
  const hasCondition = !rule || ['condition', 'periodic_check'].includes(rule.mode)
  const confirmedCondition = hasCondition ? describe(rule?.condition, item) : undefined
  const condition = hasCondition
    ? confirmedCondition || item.contact_rule_description || '提醒条件待核对'
    : undefined
  const schedule = scheduleText(item)
  const interval = item.monitoring?.interval_seconds
  const cadence =
    interval && interval > 0 && interval % 60 === 0
      ? '交易时段每' + (interval === 60 ? '' : ' ' + interval / 60 + ' ') + '分钟一次'
      : undefined
  const channels = item.revision.contact_policy?.channels
    ?.map((c) => channelLabels[c] || c)
    .join('、')
  const once = rule?.notify_on === 'first_entry' && !!condition
  const delivery = channels
    ? channels + (once ? '提醒一次' : '')
    : once
      ? '仅提醒一次，渠道待核对'
      : '提醒渠道待核对'
  const check = item.execution_mode === 'program_price'
  const preview = check && condition ? condition : item.revision.goal
  return {
    topic: topic(item),
    preview,
    condition,
    confirmedCondition,
    schedule,
    scheduleLabel:
      rule?.mode === 'due_reminder'
        ? '提醒时间'
        : rule?.mode === 'scheduled_delivery'
          ? '交付时间'
          : '检查时间',
    cadence,
    delivery,
    repeat: repetition(item),
    history: check ? '检查记录' : '研究记录',
  }
}
