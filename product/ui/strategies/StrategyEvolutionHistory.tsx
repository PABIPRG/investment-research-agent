import { appliedEvolution, evolutionHistory, evolutionResult } from './strategy-records.js'
import { instant, type Run, type Strategy } from './model.js'
import local from './StrategyDetails.module.css'
export const evolutionReason = (reason: string) =>
  String(reason).replace('影子净值', '模拟净值').replace('继续跑影子', '继续模拟跟踪')
export const evolutionActionLabel = (value: string) =>
  (
    ({
      promote: '升级',
      demote: '降级观察',
      retire: '淘汰',
      mutate: '衍生候选',
      recombine: '重组候选',
    }) as Record<string, string>
  )[value] ?? '调整'
export const evolutionStateLabel = (value: string) =>
  (
    ({
      active: '跟踪中',
      watch: '观察中',
      retired: '已停止',
      tier1: '一级',
      tier2: '二级',
      candidate: '待回测',
    }) as Record<string, string>
  )[value] ?? '待核对'
export function StrategyEvolutionHistory({
  strategy,
  runs,
  currentPreviewToken,
}: {
  currentPreviewToken?: string
  strategy: Strategy
  runs: readonly Run[]
}) {
  const events = evolutionHistory(runs, currentPreviewToken)
  if (!events.length && currentPreviewToken) return null
  return (
    <section className={local.section}>
      <h3>近期进化记录</h3>
      {!events.length ? (
        <p>尚无已保存的进化评估。</p>
      ) : (
        events.map((r) => {
          const result = evolutionResult(r)
          const actions = (result?.actions ?? []).filter(
            (a: any) =>
              a.sid === strategy.id || a.parent === strategy.id || a.parents?.includes(strategy.id),
          )
          const applied = appliedEvolution(r)
          return (
            <article className={local.signalRow} key={r.id}>
              <p>
                <time>{instant(r.created_at)}</time> ·{' '}
                {r.status !== 'completed'
                  ? '评估未完成'
                  : applied
                    ? r.result?.evolution_auto_apply?.applied
                      ? '已自动应用'
                      : '已应用'
                    : '已评估'}
              </p>
              {actions.map((a: any, i: number) => (
                <p key={i}>
                  <strong>
                    {applied ? '' : '建议'}
                    {evolutionActionLabel(a.type)}
                  </strong>
                  {a.from && a.to
                    ? ` · ${evolutionStateLabel(a.from)} → ${evolutionStateLabel(a.to)}`
                    : ''}
                  {a.name ? ` · ${a.name}` : ''}
                  {a.reason ? ` · ${evolutionReason(a.reason)}` : ''}
                </p>
              ))}
              {!actions.length && r.status === 'completed' && (
                <p>{result?.data_note || '本次没有需要应用的调整，继续跟踪。'}</p>
              )}
              {r.error && <p role="alert">{r.error}</p>}
            </article>
          )
        })
      )}
    </section>
  )
}
