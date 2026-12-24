import { evolutionActionLabel } from './strategy-preview.js'
import { ruleExplanation } from './strategy-records.js'
import { ReturnValue } from './ReturnValue.js'
import type { Strategy, StrategyView } from './model.js'
import { assetPoolRotationProgress, type StrategyInventoryItem } from './strategy-progress.js'
import css from '../Business.module.css'

export function EvolutionProgress({
  view,
  strategy,
  item,
}: {
  view: StrategyView
  strategy: Strategy
  item: StrategyInventoryItem
}) {
  const progress = item.progress
  const rotation = assetPoolRotationProgress(view, strategy, progress.validShadowDays)
  const estimate = view.pool?.per_strategy?.find((entry: any) => entry.strategy_id === strategy.id)
  const thresholds = estimate?.fitness?.absolute
  const percent = (line: number) => Number((Math.abs(line - 1) * 100).toFixed(2)) + '%'
  const archive = view.legacy_archive?.[strategy.id]
  const latestArchivedNav = archive?.shadow_days.at(-1)?.nav
  const names = Object.fromEntries(strategy.securities.map((item) => [item.code, item.name]))
  return (
    <>
      {item.band === 'pending' ? (
        <p>{item.statusText}</p>
      ) : item.band === 'candidate' ? (
        <p>先完成回测，再用之后的模拟表现评估这条策略。</p>
      ) : item.band === 'stopped' ? (
        <p>跟踪已停止，之前的评估结果仍可查看。</p>
      ) : item.band === 'tracking' ? (
        <>
          <p>
            火火至少需要 {progress.minimumShadowDays} 个交易日的模拟记录，才能评估这条策略。现在已有{' '}
            {progress.validShadowDays} 个交易日的记录。
          </p>
          {thresholds?.demote_nav > 0 && thresholds.demote_nav < 1 && (
            <p>
              累计模拟亏损达到 {percent(thresholds.demote_nav)} 时，火火会检查是否需要加上风险警示。
              {thresholds.retire_nav > 0 && thresholds.retire_nav < thresholds.demote_nav && (
                <>亏损达到 {percent(thresholds.retire_nav)} 时，会优先检查是否停止跟踪。</>
              )}
            </p>
          )}
          {Number.isFinite(thresholds?.promote_nav) &&
            thresholds.promote_nav >= 1 &&
            (item.riskWarning || !item.upgraded) && (
              <p>
                模拟累计收益达到 {percent(thresholds.promote_nav)} 后，还要通过评估才能
                {item.riskWarning ? '解除风险警示' : '升级'}。
              </p>
            )}
        </>
      ) : null}
      {(strategy.evolve?.note || estimate?.reason) && (
        <details>
          <summary>查看原始评估说明</summary>
          {strategy.evolve?.note && <p>上次生效的调整 · {strategy.evolve.note}</p>}
          {estimate?.reason && <p>用当前数据试算，结果仅供参考 · {estimate.reason}</p>}
        </details>
      )}
      {strategy.restore?.mode === 'complete' && (
        <>
          <h3>已恢复的跟踪记录</h3>
          <p>
            已恢复 {strategy.restore.shadow_days} 天的模拟记录、{strategy.restore.positions}{' '}
            条模拟持仓、{strategy.restore.signals} 条历史信号和 {strategy.restore.evolutions}{' '}
            次已生效的调整。
          </p>
          <p>
            同时保留了 {strategy.restore.derived_strategies}{' '}
            条新策略及其来源。导入前的买卖信号不会重复提醒。
          </p>
        </>
      )}
      {archive && (
        <>
          <h3>导入时的历史记录</h3>
          <p>这里保留了导入时的结果，只能查看。当前表现请看「概览」。</p>
          <dl className={css.metrics}>
            <div>
              跟踪天数 <b>{archive.shadow_days.length} 日</b>
            </div>
            <div>
              导入时的模拟净值 <b>{latestArchivedNav ?? '—'}</b>
            </div>
            <div>
              截至导入时的累计模拟收益{' '}
              <b>
                <ReturnValue
                  value={latestArchivedNav == null ? null : (latestArchivedNav - 1) * 100}
                />
              </b>
            </div>
            <div>
              已生效的调整 <b>{archive.evolutions.length} 项</b>
            </div>
          </dl>
          {archive.evolutions.map((event) => (
            <p key={event.id}>
              <strong>{event.preview_status === 'applied' ? '已生效' : '历史记录'}</strong>
              {event.applied_at ? ` · ${event.applied_at}` : ''}
              {event.actions.length
                ? ' · ' +
                  event.actions
                    .map((action) =>
                      [evolutionActionLabel(action), action.name].filter(Boolean).join(' '),
                    )
                    .join('、')
                : ''}
            </p>
          ))}
        </>
      )}
      {strategy.asset_pool && (
        <>
          <h3>模拟组合怎样换股</h3>
          <p>{ruleExplanation(strategy)}</p>
          <dl className={css.metrics}>
            <div>
              最近换股 <b>{rotation.lastRebalanceDate ?? '尚未发生'}</b>
            </div>
            <div>
              下次换股{' '}
              <b>
                {rotation.nextRotationDays != null
                  ? `约 ${rotation.nextRotationDays} 个共同交易日后`
                  : '等待模拟跟踪开始'}
              </b>
            </div>
            <div>
              当前选中 <b>{rotation.selected.length} 只</b>
            </div>
          </dl>
          <p>
            {rotation.selected.length
              ? '当前组合：' +
                rotation.selected.map((code) => `${names[code] || code}（${code}）`).join('、')
              : progress.validShadowDays
                ? '最近没有选中的证券。'
                : '还没有换股记录。'}
          </p>
        </>
      )}
    </>
  )
}
