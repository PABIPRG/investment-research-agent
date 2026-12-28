import type { MandateView } from './model.js'
import css from './History.module.css'

export function EmptyHistory({
  current,
  section,
}: {
  current: MandateView
  section: 'research' | 'notifications' | 'evidence'
}) {
  const checks = current.execution_mode === 'program_price'
  const title = {
    research: checks ? '暂无检查记录' : '暂无研究记录',
    notifications: '暂无提醒记录',
    evidence: '暂无参考资料',
  }[section]
  const note = {
    research: checks
      ? '检查行情后，这里会显示当时的报价和判断结果。'
      : '这里会显示每次研究的结论和依据。',
    notifications: '这里会显示是否满足提醒条件，以及提醒是否送达。',
    evidence: checks ? '检查行情时使用的报价和来源会显示在这里。' : '研究使用的资料会显示在这里。',
  }[section]
  const pending = current.mandate.status === 'tracking' && section !== 'evidence'
  const reason =
    pending &&
    (current.monitoring?.status === 'waiting_for_binding'
      ? '在概览里确认资料源后，火火才能开始跟进。'
      : current.monitoring?.status === 'blocked'
        ? '资料源暂不可用，请在概览里核对来源。'
        : current.monitoring?.state === 'calendar_unavailable'
          ? '交易日历暂不可用，火火还无法确认是否开市。'
          : undefined)
  return (
    <div className={css.empty}>
      <strong>{title}</strong>
      <span>{reason || note}</span>
    </div>
  )
}
