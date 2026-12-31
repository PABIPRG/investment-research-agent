import { backtestOutcome } from './backtest-outcome.js'
import { strategyWorkflowLabels, type StrategyWorkflowBand } from './strategy-route.js'
export { strategyWorkflowLabels, type StrategyWorkflowBand } from './strategy-route.js'
import { actionablePreview, outdatedPreview, adjustmentNotice } from './strategy-preview.js'
export { actionablePreview, ownPreview } from './strategy-preview.js'
import { strategyStopFact } from './strategy-records.js'
import { actionLabels, previewState, type Strategy, type StrategyView } from './model.js'
import { sourceRecovery, type SourceRecovery } from './strategy-recover.js'

import { strategyEvolutionProgress, type StrategyEvolutionProgress } from './evolution-progress.js'
export { strategyEvolutionProgress, type StrategyEvolutionProgress } from './evolution-progress.js'

export type StrategyInventoryItem = SourceRecovery & {
  strategy: Strategy
  strategyType: '固定篮子' | '动态资产池' | '板块名单'
  progress: StrategyEvolutionProgress
  band: StrategyWorkflowBand
  riskWarning: boolean
  managedSources?: boolean
  simulation?: 'backtest' | 'confirm' | 'active'
  stateLabel: string
  actionCount: number
  outdated?: 'expired' | 'stale'
  nav: number | null
  returnPct: number | null
  maxDrawdownPct: number | null
  nextAction: string
  nextLabel: string
  runningAction?: string
  verdict: string
  explanation: string
  statusText: string
  upgraded: boolean
  evaluated: boolean
}
export function strategyInventory(view: StrategyView): StrategyInventoryItem[] {
  return view.strategies.map((strategy) => {
    const plan = view.automation
    const forwardOnly = !!strategy.universe && !strategy.universe.historical_backtest
    const historyOnly = !!strategy.universe && !strategy.universe.future_shadow
    const state = plan?.enabled ? plan.simulation_members?.[strategy.id] : undefined
    const simulation = historyOnly
      ? undefined
      : forwardOnly && strategy.status === 'candidate'
        ? 'confirm'
        : state
    const recovered = sourceRecovery(strategy, plan)
    const { sourceIssue, sourceAction, recovery, waitingForSource } = recovered
    const progress = strategyEvolutionProgress(view, strategy)
    const attribution = (view.attribution?.strategies ?? []).find(
      (item: any) => item?.strategy_id === strategy.id || item?.subjects?.includes(strategy.id),
    )
    const needsReview =
      historyOnly || waitingForSource || (simulation != null && simulation !== 'active')
    const preview = needsReview ? undefined : actionablePreview(view, strategy)
    const outdated = needsReview ? undefined : outdatedPreview(view, strategy)
    const actionCount = preview?.actions.length ?? 0
    const jobs = [...(view.background_jobs ?? []), ...view.runs].filter(
      (run) =>
        (run.strategy_id === strategy.id ||
          ('subjects' in run &&
            Array.isArray(run.subjects) &&
            run.subjects.includes(strategy.id))) &&
        ['pending', 'running'].includes(run.status),
    )
    const running = jobs.find((job) => job.status === 'running') ?? jobs[0]
    const { verdict, explanation } = backtestOutcome(strategy, view.runs, running)
    const automatic =
      strategy.auto_shadow && simulation === 'confirm' && plan?.actions.includes('shadow')
    const blocked = automatic && verdict !== '达标'
    const starting = automatic && running?.action === 'shadow'
    const band: StrategyWorkflowBand =
      strategy.status === 'rejected'
        ? 'rejected'
        : strategy.status === 'retired' || strategy.evolve?.state === 'retired'
          ? 'stopped'
          : strategy.status === 'candidate'
            ? forwardOnly
              ? 'pending'
              : 'candidate'
            : strategy.status !== 'active'
              ? 'unknown'
              : needsReview
                ? 'pending'
                : 'tracking'
    // Only the applied flag is authoritative. A pending adjustment cannot change this tag.
    const riskWarning =
      (band === 'tracking' || band === 'pending') && strategy.evolve?.state === 'watch'
    const upgraded = Number(strategy.evolve?.tier) >= 2
    const evaluated = view.runs.some(
      (r) =>
        r.action === 'evolve' &&
        r.status === 'completed' &&
        (r.strategy_id === strategy.id || r.subjects?.includes(strategy.id)),
    )
    const needed = progress.remainingShadowDays > 0 || strategy.auto_shadow ? 'shadow' : 'evolve'
    const automated =
      !waitingForSource &&
      view.automation?.enabled &&
      view.automation.strategy_ids.includes(strategy.id) &&
      (view.automation.source_actions ?? view.automation.actions).includes(needed) &&
      (!plan?.simulation_members || simulation === 'active')
    let nextAction = 'records'
    if (sourceAction) nextAction = sourceAction
    else if (!running) {
      if (historyOnly && band === 'pending') nextAction = 'backtest'
      else if (band === 'pending' && !waitingForSource && simulation === 'backtest')
        nextAction = 'backtest'
      else if (blocked) nextAction = 'backtest'
      else if (band === 'pending' && !waitingForSource && simulation === 'confirm')
        nextAction = 'shadow'
      else if (actionCount) nextAction = 'proposal'
      else if (outdated && !waitingForSource) nextAction = 'evolve'
      else if (band === 'candidate') nextAction = 'backtest'
      else if (!waitingForSource && !automated && band === 'tracking')
        nextAction = plan?.source_members
          ? plan.actions.includes('shadow')
            ? 'records'
            : 'shadow'
          : needed
    }
    const stopFact = band === 'stopped' ? strategyStopFact(strategy) : undefined
    const paused = !historyOnly && waitingForSource && (band === 'pending' || band === 'candidate')
    const label = running && (actionLabels[running.action] ?? running.action)
    const statusText =
      historyOnly && !running && band === 'pending'
        ? '历史名单只用于有效期内的回测。'
        : forwardOnly && !running && band === 'pending'
          ? paused
            ? sourceIssue === 'missing_permission'
              ? '确认本次所需权限和推荐来源后，再跟踪名单确定后的行情。'
              : sourceIssue === 'unavailable'
                ? '当前行情来源不可用，改选来源后再跟踪名单确定后的行情。'
                : sourceIssue === 'background_off'
                  ? '后台验证已关闭。开启后才能继续跟踪。'
                  : sourceIssue === 'not_enrolled'
                    ? '尚未加入后台验证。加入并确认来源后才能跟踪。'
                    : '确认推荐来源后，再跟踪名单确定后的行情。'
            : '确认起点后，使用名单确定后的行情开始模拟。'
          : !paused && !running && band === 'pending' && simulation === 'backtest'
            ? '先用约定来源重跑回测，再确认模拟起点。'
            : !paused && !running && band === 'pending' && simulation === 'confirm'
              ? '等待确认模拟起点，确认后开始新一段跟踪。'
              : paused
                ? sourceIssue === 'missing_permission'
                  ? '缺少回测或后台权限，模拟跟踪和评估已暂停。'
                  : sourceIssue === 'unavailable'
                    ? '约定的资料源不可用，模拟跟踪和评估已暂停。'
                    : sourceIssue === 'background_off'
                      ? '后台验证已关闭，模拟跟踪和评估已暂停。'
                      : sourceIssue === 'not_enrolled'
                        ? '尚未加入后台验证，模拟跟踪和评估已暂停。'
                        : '尚未确认资料源，模拟跟踪和评估已暂停。'
                : running
                  ? running.status === 'pending'
                    ? `等待${label}…`
                    : `正在${label}…`
                  : actionCount
                    ? adjustmentNotice(preview)
                    : outdated
                      ? previewState(outdated)
                      : band === 'stopped'
                        ? stopFact === 'eliminated'
                          ? '已淘汰，停止模拟跟踪'
                          : stopFact === 'manual'
                            ? '已手动停止模拟跟踪'
                            : '已停止，原因待核对'
                        : band === 'rejected'
                          ? '候选未采用'
                          : band === 'unknown'
                            ? '请核对策略记录'
                            : band === 'candidate'
                              ? historyOnly
                                ? '在历史名单有效期内回测。'
                                : strategy.mutated_from
                                  ? '这条新策略需要单独回测'
                                  : '先用历史行情检验规则'
                              : riskWarning
                                ? '保留原来的模拟记录，继续跟踪'
                                : upgraded
                                  ? '已升级，继续模拟跟踪'
                                  : evaluated
                                    ? '已评估，继续模拟跟踪'
                                    : progress.remainingShadowDays > 0
                                      ? `再跟踪 ${progress.remainingShadowDays} 个交易日就能评估`
                                      : automated
                                        ? '已满足条件，等待后台评估'
                                        : '可以评估了'
    return {
      strategy,
      strategyType: strategy.universe
        ? '板块名单'
        : strategy.asset_pool
          ? '动态资产池'
          : '固定篮子',
      progress,
      band,
      riskWarning,
      ...recovered,
      managedSources: !!plan?.source_members,
      simulation,
      stateLabel: starting
        ? '影子验证启动中'
        : blocked && !paused
          ? '未进入影子验证'
          : historyOnly && band === 'pending'
            ? running
              ? '回测中'
              : '已回测'
            : paused
              ? sourceIssue === 'missing_permission'
                ? '缺少使用权限'
                : sourceIssue === 'unavailable'
                  ? '资料源不可用'
                  : sourceIssue === 'background_off'
                    ? '后台验证已关闭'
                    : sourceIssue === 'not_enrolled'
                      ? '未加入后台'
                      : '尚未确认资料源'
              : band !== 'pending'
                ? strategyWorkflowLabels[band]
                : simulation === 'confirm'
                  ? '待确认起点'
                  : running?.status === 'running'
                    ? '回测中'
                    : '待核对验证依据',
      actionCount,
      outdated,
      upgraded,
      evaluated,
      nextAction,
      nextLabel:
        sourceAction === 'bind'
          ? '核对行情来源'
          : sourceAction === 'grant'
            ? '确认授权'
            : sourceAction === 'switch'
              ? recovery === 'configure'
                ? '配置来源'
                : '切换来源'
              : sourceAction === 'enable'
                ? '开启验证'
                : sourceAction === 'enroll'
                  ? '加入后台'
                  : nextAction === 'shadow' && simulation === 'confirm'
                    ? '确认模拟起点'
                    : nextAction === 'records'
                      ? running
                        ? '查看进度'
                        : '查看近期操作'
                      : nextAction === 'proposal'
                        ? '查看调整'
                        : outdated
                          ? '重新评估'
                          : actionLabels[nextAction],
      runningAction: running?.action,
      verdict,
      explanation,
      statusText: starting
        ? '已安排模拟起点，等待后台回执。'
        : blocked && !paused
          ? explanation || '尚无可自动跟踪的达标报告。'
          : !paused && !running && band === 'pending' && simulation === 'backtest'
            ? '当前来源缺少有效验证依据，历史结果保留。'
            : statusText,
      nav: Number.isFinite(attribution?.nav) ? attribution.nav : null,
      returnPct: Number.isFinite(attribution?.return_pct) ? attribution.return_pct : null,
      maxDrawdownPct: Number.isFinite(attribution?.max_drawdown_pct)
        ? attribution.max_drawdown_pct
        : null,
    }
  })
}

export { filterStrategyInventory, sortStrategyInventory } from './strategy-search.js'

export { assetPoolRotationProgress } from './strategy-rotation.js'
