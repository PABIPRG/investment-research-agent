import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { StatusTag } from '../shared/StatusTag.js'
import {
  actionLabels,
  instant,
  ruleLabel,
  runLabels,
  type Edit,
  type StrategyView,
  type StrategySchedule,
} from './model.js'
import css from '../Business.module.css'
import panel from '../shared/Panel.module.css'
import local from './Strategy.module.css'
export function BackgroundPanel({
  view,
  edit,
  embedded = false,
}: {
  view: StrategyView
  edit: (value: Edit) => void
  embedded?: boolean
}) {
  const plan = view.automation
  if (!plan) return null
  const waiting = plan.source_status === 'waiting_for_binding'
  const managed = !!plan.source_members
  const blocked = Object.values(plan.source_members ?? {}).includes('blocked')
  const policy: StrategySchedule = {
    revision: plan.revision,
    enabled: plan.enabled,
    daily_time: plan.daily_time,
    strategy_ids: plan.strategy_ids,
    actions: managed
      ? plan.actions.includes('shadow')
        ? ['backtest', 'shadow']
        : ['backtest']
      : plan.actions,
    retest_days: plan.retest_days,
    lookback_days: plan.lookback_days,
    event_candidates: !managed && plan.event_candidates,
    archive_recall: !managed && plan.archive_recall,
  }
  const pending = view.suggestions?.filter((s) => s.status === 'pending') ?? []
  return (
    <section
      className={embedded ? local.backgroundEmbedded : `${panel.panel} ${local.background}`}
      aria-label="策略后台与候选建议"
    >
      <div className={local.backgroundHead}>
        <div>
          <h2>
            后台验证{' '}
            <StatusTag
              tone={
                !plan.enabled ? 'muted' : !waiting && plan.strategy_ids.length ? 'active' : 'warn'
              }
            >
              {plan.enabled
                ? waiting
                  ? blocked
                    ? '资料源暂不可用'
                    : '资料源待绑定'
                  : plan.strategy_ids.length
                    ? '已开启'
                    : '已开启 · 等待策略'
                : '已关闭'}
            </StatusTag>
          </h2>
          <p className={css.note}>
            工作日 {plan.daily_time}（北京时间） · 回测间隔 {plan.retest_days} 天 · 样本{' '}
            {plan.lookback_days} 天
          </p>
          <p className={css.note}>
            {(plan.source_actions ?? policy.actions)
              .map((action) => actionLabels[action])
              .join(' · ')}
            {plan.default_enrollment
              ? ' · 保存的策略自动加入'
              : ` · ${plan.strategy_ids.length} 项策略`}
            {!waiting && plan.enabled && plan.next_at ? ` · 下次 ${instant(plan.next_at)}` : ''}
          </p>
          <p className={css.note}>
            {!plan.enabled
              ? '保存的验证记录和未移出成员的约定仍会保留。'
              : waiting && blocked
                ? '请检查连接状态或重新选择资料源，受影响的策略不会自动运行。'
                : waiting
                  ? '后台验证需先绑定资料源，当前不会自动取数。可在策略详情手动发起获准的回测。'
                  : plan.source_members
                    ? '已确认 ' +
                      Object.values(plan.source_members).filter((s) => s === 'ready').length +
                      ' 项资料源。' +
                      (policy.actions.includes('shadow')
                        ? '单独确认起点后才自动更新模拟。'
                        : '只对来源可用的成员执行定期回测。')
                    : '后台运行时会按日更新。可在策略详情手动验证。'}
          </p>
        </div>
        <div className={local.planActions}>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              edit({
                action: 'schedule',
                schedule: policy,
                backtestsOnly: managed,
                strategies: view.strategies,
              })
            }
          >
            后台设置
          </Button>
          {waiting && plan.enabled && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => edit({ action: 'schedule', payload: { ...policy, enabled: false } })}
            >
              关闭后台验证
            </Button>
          )}
        </div>
      </div>
      {pending.length > 0 && (
        <div className={local.proposal}>
          <h2>待确认候选 · {pending.length}</h2>
          {pending.map((s) => (
            <article key={s.id}>
              <strong>{s.document.candidate.name}</strong>
              <p>
                {s.source_kind === 'archive' ? '归档策略重启用建议' : '事件研究建议'} ·{' '}
                {ruleLabel(s.document.candidate)} ·{' '}
                {s.document.candidate.securities.map((x) => x.name).join('、')}
              </p>
              <p>{s.document.candidate.rationale}</p>
              <p className={css.note}>尚未保存为策略，未开始验证。{instant(s.created_at)}</p>
              <details>
                <summary>查看规则与来源</summary>
                <p>
                  {Object.entries(s.document.candidate.params)
                    .map(([k, v]) => `${k}=${v}`)
                    .join('，')}
                </p>
                {s.document.evidence.map((e: any, i: number) => (
                  <p key={i}>
                    {e.source || '策略归档'} · {e.observed_at ? instant(e.observed_at) : e.date}{' '}
                    {e.regime || ''}
                    {e.evidence_ref && <small>来源引用：{e.evidence_ref}</small>}
                  </p>
                ))}
              </details>
              <button
                disabled={waiting}
                onClick={() =>
                  edit({ action: 'accept_suggestion', payload: { suggestion_id: s.id } })
                }
              >
                查看并确认保存
              </button>
            </article>
          ))}
        </div>
      )}
      {!!view.background_jobs?.length && (
        <details>
          <summary>最近后台执行</summary>
          {view.background_jobs.slice(0, 12).map((job) => (
            <p key={job.id}>
              <strong>
                {view.strategies.find((s) => s.id === job.strategy_id)?.name || '范围内归档'}
              </strong>{' '}
              · {actionLabels[job.action]} · {runLabels[job.status] || job.status}
              <small>
                {instant(job.updated_at)}
                {job.error ? ` · ${job.error}` : ''}
              </small>
            </p>
          ))}
        </details>
      )}
      {!!view.planner_jobs?.length && (
        <details>
          <summary>事件候选研究进度</summary>
          {view.planner_jobs.slice(0, 8).map((job) => (
            <p key={job.id}>
              {runLabels[job.status] || job.status} · {instant(job.updated_at)}
              {job.error ? ` · ${job.error}` : ''}
            </p>
          ))}
        </details>
      )}
    </section>
  )
}
