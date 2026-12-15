import { paramLabels, ruleLabel, verification, type Run, type Strategy } from './model.js'
export function strategyStopFact(strategy: Strategy): 'eliminated' | 'manual' | undefined {
  if (strategy.evolve?.state === 'retired') return 'eliminated'
  if (strategy.status === 'retired') return 'manual'
  return undefined
}
export function evolutionResult(run: Run) {
  return run.result?.evolution ?? run.result
}
export function appliedEvolution(run: Run) {
  return (
    run.status === 'completed' &&
    (evolutionResult(run)?.applied === true ||
      run.action === 'apply' ||
      run.result?.evolution_auto_apply?.applied === true)
  )
}
/** A confirmed token replaces its successful proposal receipt; failures stay visible. */
export function evolutionHistory(runs: readonly Run[], currentPreviewToken?: string): Run[] {
  const applied = new Map<string, string>()
  for (const run of runs) {
    const token = evolutionResult(run)?.preview_token
    if (typeof token === 'string' && token && appliedEvolution(run) && !applied.has(token))
      applied.set(token, run.id)
  }
  return runs
    .filter((run) => {
      if (!['evolve', 'apply'].includes(run.action)) return false
      if (run.status !== 'completed') return true
      const token = evolutionResult(run)?.preview_token
      if (typeof token !== 'string' || !token) return true
      if (applied.has(token)) return applied.get(token) === run.id
      return token !== currentPreviewToken
    })
    .slice(0, 20)
}
export function backtestRecordState(strategy: Strategy) {
  const hasReport = !!strategy.backtest?.out_of_sample
  const completed =
    hasReport ||
    !!strategy.backtest?.ran_at ||
    strategy.status === 'active' ||
    ['passed', 'not_passed'].includes(strategy.verification_status)
  const conclusion = verification[strategy.verification_status] ?? '结论待核对'
  return {
    hasReport,
    completed,
    label: completed ? conclusion : strategy.status === 'candidate' ? '待回测' : '回测记录待核对',
    missing: completed
      ? `已保存回测结论：${conclusion}。当前记录缺少详细报告。`
      : strategy.status === 'candidate'
        ? '尚未完成回测，可从「更多操作」运行回测。'
        : '当前记录缺少回测明细，可查看运行记录。',
  }
}

export function strategyRuleSummary(strategy: Strategy) {
  const params = Object.entries(strategy.params)
    .map(([key, value]) =>
      key === 'n' ? `观察 ${value} 天` : `${paramLabels[key] ?? key} ${value}`,
    )
    .join('，')
  return [ruleLabel(strategy), params].filter(Boolean).join(' · ')
}
