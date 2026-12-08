import { DetailPanel } from '../DetailPanel.js'
import { useSignalReturn } from './useStrategyReturn.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import {
  actionLabels,
  participation,
  pct,
  ruleLabels,
  verification,
  type Edit,
  type Strategy,
  type StrategyView,
} from './model.js'
import { StrategyDetailRecords } from './StrategyDetailRecords.js'
import { EvolutionProgress } from './EvolutionProgress.js'
import css from '../Business.module.css'
import local from './StrategyDetails.module.css'

export function StrategyDetails({
  strategy: s,
  view,
  close,
  edit,
}: {
  strategy: Strategy
  view: StrategyView
  close: () => void
  edit: (e: Edit) => void
}) {
  const attr = view.attribution.strategies?.find(
      (r: any) => r.strategy_id === s.id || r.subjects?.includes(s.id),
    ),
    preview = view.previews?.[s.id] ?? view.preview
  const runs = view.runs.filter((r) => r.strategy_id === s.id || r.subjects?.includes(s.id))
  const positions = (view.strategy_positions ?? []).filter((p) => p.strategy_id === s.id)
  const signals = (view.strategy_signals ?? []).filter((p) => p.strategy_id === s.id)
  const returnedSignal = useSignalReturn(s.id)
  const shownSignals = [...signals].sort(
    (a, b) => Number(b.id === returnedSignal) - Number(a.id === returnedSignal),
  )
  const ownPreview = preview.strategy_id === s.id
  const primaryAction =
    s.status === 'candidate' || !s.backtest?.out_of_sample ? 'backtest' : 'shadow'

  return (
    <DetailPanel
      title={`${s.name} · 验证记录`}
      close={close}
      selectionContext={serializeEntityContext({
        kind: 'strategy',
        id: s.id,
        name: s.name,
        revision: s.revision,
        status: s.status,
        securities: s.securities.map((x) => `${x.code} ${x.name}`),
      })}
    >
      <div className={local.stack}>
        <section className={local.hero} aria-label="策略概览与核心指标">
          <div className={local.heroTop}>
            <span className={local.targets}>
              {s.securities.map((x) => `${x.name} (${x.code})`).join('、')}
            </span>
            <span className={local.pill}>{ruleLabels[s.kind]}</span>
            <span
              className={local.pill}
              data-tone={
                s.status === 'active' ? 'accent' : s.status === 'candidate' ? 'warn' : undefined
              }
            >
              {participation[s.status]}
            </span>
            <span
              className={local.pill}
              data-tone={s.verification_status === 'passed' ? 'accent' : undefined}
            >
              {verification[s.verification_status]}
            </span>
            {s.asset_pool && (
              <span className={local.pill}>
                动态资产池 · 持前 {s.asset_pool.top_n} 只 / {s.asset_pool.rebalance_days} 日换股
              </span>
            )}
            {s.restore?.mode === 'complete' && (
              <span className={local.pill} data-tone="accent">
                已恢复完整运行态
              </span>
            )}
          </div>
          {s.rationale && <p className={local.rationale}>{s.rationale}</p>}
          <div className={local.kpiGrid}>
            <div className={local.kpi}>
              <span>影子收益</span>
              <strong>{pct(attr?.return_pct)}</strong>
            </div>
            <div className={local.kpi}>
              <span>最大回撤</span>
              <strong>{pct(attr?.max_drawdown_pct)}</strong>
            </div>
            <div className={local.kpi}>
              <span>已平仓模拟</span>
              <strong>{attr?.closed_trades ?? '—'} 笔</strong>
            </div>
          </div>
          <div className={local.actionBar}>
            {(['backtest', 'shadow', 'evolve'] as const).map((action) => (
              <button
                key={action}
                data-variant={action === primaryAction ? 'primary' : undefined}
                disabled={action !== 'backtest' && s.status !== 'active'}
                onClick={() => edit({ action, strategy: s })}
              >
                {actionLabels[action]}
              </button>
            ))}
            <button onClick={() => edit({ action: 'signal_policy', strategy: s })}>
              信号闭环设置
            </button>
          </div>
          {primaryAction === 'backtest' && (
            <p className={local.nextHint}>
              建议下一步：先运行历史回测验证样本外表现，再推进影子验证与自进化预案。
            </p>
          )}
        </section>

        <section className={local.section}>
          <div className={local.sectionHead}>
            <h3>策略研究持仓</h3>
            <div className={local.sectionMeta}>
              <span
                className={local.pill}
                data-tone={s.execution_policy?.paper_trade ? 'accent' : undefined}
              >
                虚拟持仓：{s.execution_policy?.paper_trade ? '自动更新' : '已关闭'}
              </span>
              <span className={local.pill}>
                买卖信号：{s.execution_policy?.signal_notifications ? '按渠道提醒' : '不提醒'}
              </span>
              <span className={local.pill}>
                自进化：
                {s.execution_policy?.evolution_notifications
                  ? s.execution_policy?.auto_apply_evolution
                    ? '自动应用（仅应用内）'
                    : '应用内提醒确认'
                  : '不提醒'}
              </span>
            </div>
          </div>
          <p className={local.policyNote}>
            仅维护策略研究虚拟仓位与状态，不会自动下单，也不会修改真实持仓或券商账户。
          </p>
          {!positions.length ? (
            <p className={local.emptyNote}>
              尚未形成策略研究持仓。完成回测并推进影子验证后，下一交易日开盘信号会写入这里。
            </p>
          ) : (
            <div className={css.tableWrap}>
              <table className={css.table}>
                <thead>
                  <tr>
                    <th>证券</th>
                    <th>数量</th>
                    <th>平均成本</th>
                    <th>最新价</th>
                    <th>现金 / 权益</th>
                    <th>状态</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p) => (
                    <tr key={p.symbol}>
                      <td>
                        {p.name}
                        <small>{p.symbol}</small>
                      </td>
                      <td>{p.quantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</td>
                      <td>{p.avg_cost == null ? '—' : `${p.avg_cost.toFixed(2)} 元`}</td>
                      <td>{p.last_price == null ? '—' : `${p.last_price.toFixed(2)} 元`}</td>
                      <td>
                        {p.cash.toFixed(2)} / {p.equity.toFixed(2)} 元
                      </td>
                      <td>
                        {p.status === 'holding' ? '模拟持仓' : '空仓'} · {p.updated_day}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className={local.section}>
          <div className={local.sectionHead}>
            <h3>近期买卖信号</h3>
            <span className={local.pill}>{signals.length} 条</span>
          </div>
          {!signals.length ? (
            <p className={local.emptyNote}>尚无已执行的模拟买卖信号。</p>
          ) : (
            <div className={local.signalList}>
              {shownSignals.slice(0, 20).map((signal) => (
                <article
                  className={local.signalRow}
                  key={signal.id}
                  data-returned-signal={signal.id === returnedSignal || undefined}
                  tabIndex={signal.id === returnedSignal ? -1 : undefined}
                >
                  {signal.id === returnedSignal && <span className={local.pill}>本次提醒</span>}
                  <p>
                    <strong>
                      {signal.side === 'buy' ? '买入' : '卖出'} {signal.name}
                    </strong>{' '}
                    · {signal.trade_date} 开盘 {signal.price.toFixed(2)} 元 ×{' '}
                    {signal.quantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })} 股
                  </p>
                  <small>
                    信号日 {signal.signal_date} · 模拟持仓 {signal.before_quantity.toFixed(4)} →{' '}
                    {signal.after_quantity.toFixed(4)} 股
                    {signal.realized_pnl == null
                      ? ''
                      : ` · 已实现 ${signal.realized_pnl.toFixed(2)} 元`}{' '}
                    · 通知{' '}
                    {signal.notifications.length
                      ? signal.notifications.map((n) => `${n.channel}:${n.status}`).join('、')
                      : signal.notification_state}
                  </small>
                </article>
              ))}
            </div>
          )}
        </section>

        <EvolutionProgress view={view} strategy={s} />

        <StrategyDetailRecords
          strategy={s}
          view={view}
          runs={runs}
          preview={preview}
          ownPreview={ownPreview}
          edit={edit}
        />

        {s.status !== 'retired' && (
          <div className={local.dangerFooter}>
            <span>停止后该策略不再参与后台回测、影子验证与信号提醒。</span>
            <button data-variant="danger" onClick={() => edit({ action: 'retire', strategy: s })}>
              停止这项策略验证
            </button>
          </div>
        )}
      </div>
    </DetailPanel>
  )
}
