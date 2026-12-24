import { text, uiLanguage, type UiText } from '../i18n/runtime.js'
import type { MandateView } from './model.js'
export const triggerLabels: Record<string, string> = {
  all: '全部跟进方式',
  scheduled_delivery: '定时交付',
  periodic_check: '定时检查',
  due_reminder: '到时提醒',
  source: '资料变化',
  investment: '持仓或自选变化',
  other: '其他变化',
  unconnected: '待接入跟进',
}
const hookLabels: Record<string, string> = {
  'financial.summary_changed': '财务摘要变化',
  'company.profile_changed': '公司资料变化',
  'company.announcements_changed': '公司公告更新',
  'quote.snapshot_changed': '证券报价变化',
  'market.quote_changed': '行情变化',
  'market.technical_changed': '技术指标变化',
  'market.news_changed': '新闻变化',
  'market.brief_changed': '简报资料变化',
  'investment.facts_revised': '持仓或自选记录变化',
  'schedule.due': '约定时间到达',
}
const hookDescriptions: Record<string, string> = {
  'financial.summary_changed': '取得新的财务摘要后，核对与你的研究问题有关的变化。',
  'company.profile_changed': '公司资料更新后，核对是否影响原有判断。',
  'company.announcements_changed': '披露清单有新公告时，核对标题、发布时间和原文链接。',
  'quote.snapshot_changed': '取得新报价后，按你保存的条件进行核对。',
  'market.quote_changed': '行情更新后，检查是否达到约定条件。',
  'market.technical_changed': '技术指标更新后，检查与你的委托有关的变化。',
  'market.news_changed': '取得新的相关消息后，再核对是否需要跟进。',
  'market.brief_changed': '盘前或盘后资料更新后，按约整理新的内容。',
  'investment.facts_revised': '你修改持仓或自选记录后，重新核对相关研究。',
  'schedule.due': '到约定时间后，按你的安排整理资料、检查条件或提醒。',
}
export function mandateHooks(item: MandateView) {
  const ids = [
    ...new Set([
      ...(item.dependencies || []).filter((d) => d.active !== false).map((d) => d.hook_type),
      ...(item.revision.triggers || []).map((t) => t.hook_type),
    ]),
  ]
  if (item.schedules?.some((s) => s.enabled !== false) && !ids.includes('schedule.due'))
    ids.push('schedule.due')
  return ids.map((id) => ({
    id,
    label: hookLabels[id] || '其他变化',
    description: hookDescriptions[id] || '另有已保存的跟进条件，具体安排请查看委托详情。',
  }))
}
export function triggerKind(item: MandateView): string {
  const mode = item.revision.contact_policy?.mode
  if (mode && mode !== 'condition') return Object.hasOwn(triggerLabels, mode) ? mode : 'other'
  const hooks = mandateHooks(item)
  if (hooks.some((h) => /^(market\.|quote\.|financial\.|company\.)/.test(h.id))) return 'source'
  if (hooks.some((h) => h.id === 'investment.facts_revised')) return 'investment'
  return hooks.length ? 'other' : 'unconnected'
}
export function matchesTrigger(item: MandateView, value: string) {
  if (value === 'all') return true
  if (value === 'investment')
    return mandateHooks(item).some((h) => h.id === 'investment.facts_revised')
  return triggerKind(item) === value
}

/** The sidecar owns the exchange calendar. A pending run can wait across a market break. */
export function intradayProgress(item: MandateView, t: UiText = text) {
  if (
    item.mandate.status !== 'tracking' ||
    !item.monitoring?.enabled ||
    !item.monitoring.state ||
    item.position_risk?.reason ||
    item.executions.some(
      (e) => e.mandate_revision === item.mandate.current_revision && e.status === 'running',
    )
  )
    return
  switch (item.monitoring.state) {
    case 'waiting_open':
      return {
        title: t('arrival.marketClosed'),
        detail: t('arrival.marketClosedDetail'),
        attention: false,
      }
    case 'calendar_unavailable':
      return {
        title: t('arrival.calendarUnavailable'),
        detail: t('arrival.calendarUnavailableDetail'),
        attention: true,
      }
    case 'awaiting_quote':
      return {
        title: t('arrival.awaitingQuote'),
        detail: t('arrival.awaitingQuoteDetail'),
        attention: true,
      }
  }
}

export function nextTrigger(item: MandateView, t: UiText = text) {
  if (item.mandate.status === 'paused') return t('schedule.paused')
  if (item.mandate.status === 'ended') return t('schedule.ended')
  if (item.monitoring?.status) return item.monitoring.detail
  const mode = item.revision.contact_policy?.mode
  if (mode && mode !== 'condition') {
    const next = item.schedules
      ?.filter((s) => s.enabled !== false && Number.isFinite(Date.parse(s.next_due_at)))
      .sort((a, b) => Date.parse(a.next_due_at) - Date.parse(b.next_due_at))[0]
    if (!next) return t('schedule.unverified')
    const time = new Intl.DateTimeFormat(uiLanguage() === 'en' ? 'en-GB' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: next.timezone,
    }).format(new Date(next.next_due_at))
    return `${time} · ${({ scheduled_delivery: t('schedule.delivery'), periodic_check: t('schedule.check'), due_reminder: t('schedule.reminder') } as Record<string, string>)[mode] || t('schedule.agreed')}`
  }
  if (item.monitoring?.enabled) return item.monitoring.detail.split('；')[0]
  return item.monitoring?.detail || '持续资料发现尚未接入'
}
