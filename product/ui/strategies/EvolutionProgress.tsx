import { participation, pct, type Strategy, type StrategyView } from './model.js'
import { assetPoolRotationProgress, strategyEvolutionProgress } from './strategy-progress.js'
import css from '../Business.module.css'

export function EvolutionProgress({ view, strategy }: { view: StrategyView; strategy: Strategy }) {
  const progress = strategyEvolutionProgress(view, strategy)
  const rotation = assetPoolRotationProgress(view, strategy, progress.validShadowDays)
  const archive = view.legacy_archive?.[strategy.id]
  const latestArchivedNav = archive?.shadow_days.at(-1)?.nav
  const names = Object.fromEntries(strategy.securities.map((item) => [item.code, item.name]))
  return (
    <>
      <h3>自进化进度</h3>
      <dl className={css.metrics}>
        <div>
          有效影子日期{' '}
          <b>
            {progress.validShadowDays} / {progress.minimumShadowDays}
          </b>
        </div>
        <div>
          距离门槛{' '}
          <b>
            {progress.remainingShadowDays ? `还差 ${progress.remainingShadowDays} 日` : '已满足'}
          </b>
        </div>
        <div>
          衍生候选 <b>{progress.derivativeCandidates} 个</b>
        </div>
        <div>
          已衍生策略 <b>{progress.derivativeStrategies.length} 个</b>
        </div>
      </dl>
      <p>{progress.reason}</p>
      {progress.derivativeStrategies.length > 0 && (
        <p>
          已产生：
          {progress.derivativeStrategies
            .map((item) => `${item.name}（${participation[item.status] || item.status}）`)
            .join('、')}
        </p>
      )}
      {strategy.restore?.mode === 'complete' && (
        <>
          <h3>导入运行态</h3>
          <p>
            已恢复 {strategy.restore.shadow_days} 个影子日期、{strategy.restore.positions}{' '}
            条模拟持仓、{strategy.restore.signals} 条历史信号和 {strategy.restore.evolutions}{' '}
            项已应用进化。
          </p>
          <p>
            父子谱系和 {strategy.restore.derived_strategies}{' '}
            个衍生策略已保留；历史信号不会重新通知， 导入后的新成交才进入当前通知队列。
          </p>
        </>
      )}
      {archive && (
        <>
          <h3>导入时已应用的进化</h3>
          <p>
            以下审计档案保持只读；当前回测与影子是否已恢复，以上方“导入运行态”和实际策略记录为准。
          </p>
          <dl className={css.metrics}>
            <div>
              导入净值 <b>{archive.shadow_days.length} 日</b>
            </div>
            <div>
              末日净值 <b>{latestArchivedNav ?? '—'}</b>
            </div>
            <div>
              末日收益{' '}
              <b>{pct(latestArchivedNav == null ? null : (latestArchivedNav - 1) * 100)}</b>
            </div>
            <div>
              已应用进化 <b>{archive.evolutions.length} 项</b>
            </div>
          </dl>
          {archive.evolutions.map((event) => (
            <p key={event.id}>
              <strong>
                {event.preview_status === 'applied' ? '已应用' : event.preview_status}
              </strong>
              {event.applied_at ? ` · ${event.applied_at}` : ''}
              {event.actions.length
                ? ' · ' +
                  event.actions
                    .map((action) => action.name || action.reason || action.type)
                    .join('、')
                : ''}
            </p>
          ))}
        </>
      )}
      {strategy.asset_pool && (
        <>
          <h3>动态资产池轮动</h3>
          <p>
            每 {strategy.asset_pool.rebalance_days} 个共同交易日，按技术规则过滤后以{' '}
            {strategy.asset_pool.ranking_days} 日动量排序，等权持有前 {strategy.asset_pool.top_n}{' '}
            只。
          </p>
          <dl className={css.metrics}>
            <div>
              最近换股 <b>{rotation.lastRebalanceDate ?? '尚未发生'}</b>
            </div>
            <div>
              下次换股{' '}
              <b>
                {rotation.nextRotationDays != null
                  ? `约 ${rotation.nextRotationDays} 个共同交易日后`
                  : '等待影子验证开始'}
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
                ? '最近一次换股没有标的通过技术条件，当前保持空仓。'
                : '尚无换股记录；该池不会在每次更新时换股，需先达到换股间隔。'}
          </p>
        </>
      )}
    </>
  )
}
