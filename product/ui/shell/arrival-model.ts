import { text, type UiText } from '../i18n/runtime.js'
import { intradayProgress, nextTrigger } from '../mandates/triggers.js'
import type { MandateView } from '../mandates/model.js'
import { sourceProblem } from '../mandates/model.js'
import { isIndexScope } from '../../index-alert.js'
export function canRetryBaseline(item: MandateView) {
  return (
    item.requires_comparison_baseline !== false &&
    !item.baseline &&
    item.mandate.status === 'tracking' &&
    !item.monitoring?.status &&
    item.executions.some((e) => ['failed', 'interrupted'].includes(e.status)) &&
    !item.executions.some((e) => ['running', 'queued'].includes(e.status))
  )
}
export function arrivalStatus(item: MandateView, t: UiText = text) {
  if (item.mandate.status === 'pending_requirements')
    return {
      priority: 0,
      title: t('arrival.needsScope'),
      detail: t('arrival.needsScopeDetail'),
      action: t('arrival.scopeAction'),
    }
  if (item.monitoring?.status) {
    const blocked = item.monitoring.status === 'blocked'
    const sourceTarget = item.source_agreement?.key
    return {
      priority: 2,
      title: t(blocked ? 'arrival.sourceBlocked' : 'arrival.sourceMissing'),
      detail: item.monitoring.detail,
      sourceTarget,
      action: sourceTarget
        ? t(blocked ? 'arrival.changeSource' : 'arrival.chooseSource')
        : t('arrival.viewMandate'),
    }
  }
  const monitoring = intradayProgress(item, t)
  if (monitoring)
    return {
      priority: monitoring.attention ? 2 : 5,
      title: monitoring.title,
      detail: monitoring.detail,
      action: t('arrival.progressAction'),
    }
  if (item.position_risk) {
    const p = item.position_risk
    return {
      priority: p.reason === 'position_target_consumed' ? 1 : 4,
      title:
        p.reason === 'position_target_consumed'
          ? t('arrival.riskTriggered')
          : p.reason
            ? t('arrival.riskCheck')
            : t('arrival.priceTracking'),
      detail:
        p.reason === 'position_target_consumed'
          ? t('arrival.riskDone')
          : p.reason
            ? t('arrival.riskReview')
            : t('arrival.riskPrices', { cost: p.basis_cost, price: p.resolved_price }),
      action: t('arrival.riskAction'),
    }
  }
  const latest = item.executions[0]
  if (
    latest?.status === 'failed' &&
    (item.execution_mode !== 'program_price' ||
      latest.mandate_revision === item.mandate.current_revision)
  )
    return {
      priority: 1,
      title: t('arrival.failed'),
      detail:
        (item.executions[0].result?.error || t('arrival.failedDetail')) +
        (item.executions.some((e) => e.status === 'succeeded')
          ? t('arrival.previousKept')
          : t('arrival.recordsKept')),
      action: t('arrival.researchAction'),
    }
  const problem = sourceProblem(item)
  if (problem)
    return {
      priority: 2,
      title: t('arrival.sourceFailed'),
      detail: problem,
      action: t('arrival.sourceAction'),
    }
  if (item.execution_mode === 'program_price') {
    const last = item.decisions?.[0]
    const condition =
      last?.mandate_revision === item.mandate.current_revision ? last?.condition_result : undefined
    if (isIndexScope(item.revision?.scope)) {
      const state = condition
      return {
        priority: state === 'met' ? 1 : 4,
        title:
          state === 'met'
            ? t('arrival.indexMet')
            : state === 'unmet'
              ? t('arrival.indexUnmet')
              : t('arrival.indexUnknown'),
        detail: t('arrival.indexDetail'),
        action: t('arrival.indexAction'),
      }
    }
    return {
      priority: condition === 'met' ? 1 : 4,
      title:
        condition === 'unmet'
          ? t('arrival.notAtPrice')
          : condition === 'met'
            ? t('arrival.priceMet')
            : t('arrival.priceUnknown'),
      detail:
        condition === 'unmet'
          ? t('arrival.priceUnmetDetail')
          : condition === 'met'
            ? t('arrival.priceMetDetail')
            : t('arrival.priceUnknownDetail'),
      action: t('arrival.priceAction'),
    }
  }
  if (item.decisions?.[0]?.condition_result === 'unknown')
    return {
      priority: 3,
      title: t('arrival.waitingEvidence'),
      detail: t('arrival.waitingDetail'),
      action: t('arrival.evidenceAction'),
    }
  const mode = item.revision?.contact_policy?.mode
  if (mode && ['due_reminder', 'scheduled_delivery', 'periodic_check'].includes(mode)) {
    const pending = item.executions[0]?.status
    if (pending === 'running' || pending === 'queued')
      return {
        priority: 4,
        title: pending === 'running' ? t('arrival.running') : t('arrival.queued'),
        detail: pending === 'running' ? t('arrival.runningDetail') : t('arrival.queuedDetail'),
        action: t('arrival.progressAction'),
      }
    return {
      priority: 4,
      title:
        mode === 'due_reminder'
          ? t('arrival.nextReminder')
          : mode === 'scheduled_delivery'
            ? t('arrival.scheduled')
            : t('arrival.nextCheck'),
      detail: nextTrigger(item, t),
      action: t('arrival.scheduleAction'),
    }
  }
  if (!item.baseline)
    return {
      priority: 4,
      title: t('arrival.firstResult'),
      detail: t('arrival.firstDetail'),
      action: t('arrival.progress'),
    }
  if (!item.monitoring?.enabled)
    return {
      priority: 5,
      title: t('arrival.kept'),
      detail: t('arrival.manualDetail'),
      action: t('arrival.keptAction'),
    }
  return {
    priority: 5,
    title: t('arrival.following'),
    detail: t('arrival.followingDetail'),
    action: t('arrival.recordsAction'),
  }
}
export function arrivalItem(items: MandateView[], t: UiText = text) {
  return items
    .filter((x) => !['paused', 'ended'].includes(x.mandate.status))
    .map((item, index) => ({ item, index, state: arrivalStatus(item, t) }))
    .sort((a, b) => a.state.priority - b.state.priority || a.index - b.index)[0]
}
