import type { Edit, Strategy, StrategySchedule, StrategyView } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'

type Plan = NonNullable<StrategyView['automation']>
type SourceIssue = NonNullable<Plan['source_issues']>[string]

export type SourceRecovery = {
  sourceIssue?: Exclude<SourceIssue['status'], 'blocked' | 'waiting_for_binding'>
  sourceAction?: 'bind' | 'grant' | 'switch' | 'enable' | 'enroll'
  recovery?: SourceIssue['recover']
  waitingForSource: boolean
}

export function sourceRecovery(strategy: Strategy, plan?: Plan): SourceRecovery {
  if (
    !plan ||
    !['active', 'candidate'].includes(strategy.status) ||
    strategy.evolve?.state === 'retired' ||
    (strategy.universe && !strategy.universe.future_shadow)
  )
    return { waitingForSource: false }
  const issue = plan.source_issues?.[strategy.id]
  const member = plan.source_members?.[strategy.id]
  const status =
    issue?.status ??
    (!plan.enabled
      ? 'background_off'
      : plan.source_members
        ? (member ?? 'not_enrolled')
        : plan.source_status)
  const sourceIssue =
    status === 'waiting_for_binding' ? 'unbound' : status === 'blocked' ? 'unavailable' : status
  if (!sourceIssue || sourceIssue === 'ready') return { sourceIssue, waitingForSource: false }
  const recovery = issue?.recover
  const sourceAction =
    recovery === 'bind'
      ? sourceIssue === 'missing_permission'
        ? 'grant'
        : 'bind'
      : sourceIssue === 'background_off'
        ? 'enable'
        : sourceIssue === 'not_enrolled'
          ? 'enroll'
          : sourceIssue === 'unbound' && !recovery
            ? 'bind'
            : 'switch'
  return { sourceIssue, sourceAction, recovery, waitingForSource: true }
}

export function backgroundHold(plan?: Plan) {
  if (!plan?.enabled || plan.source_status !== 'waiting_for_binding') return
  const members = plan.source_members
  if (members && !Object.keys(members).length)
    return {
      label: '等待加入策略',
      note: '目前没有可验证的策略。加入策略并确认资料源后，后台才会取数。',
    }
  const issues = Object.values(plan.source_issues ?? {})
  if (
    Object.values(members ?? {}).includes('blocked') ||
    issues.some((i) => i.status === 'unavailable')
  )
    return {
      label: '资料源不可用',
      note: '请在策略列表中检查连接或切换来源。受影响的策略不会自动运行。',
    }
  if (issues.some((i) => i.status === 'missing_permission'))
    return {
      label: '缺少使用权限',
      note: '请在策略列表中核对来源和所需权限。确认前后台不会取数。',
    }
  return {
    label: '尚未确认资料源',
    note: '可在策略列表中确认推荐来源。确认前后台不会取数。',
  }
}

export function backgroundSchedule(plan: Plan): StrategySchedule {
  const managed = !!plan.source_members
  return {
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
}

export function scheduleRecovery(
  view: StrategyView,
  item: StrategyInventoryItem,
): Edit | undefined {
  const plan = view.automation
  if (!plan) return
  const ids = new Set(plan.strategy_ids)
  if (item.sourceAction === 'enroll') ids.add(item.strategy.id)
  return {
    action: 'schedule',
    schedule: { ...backgroundSchedule(plan), enabled: true, strategy_ids: [...ids] },
    backtestsOnly: !!plan.source_members,
    strategies: view.strategies,
  }
}
