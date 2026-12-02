import { BacktestReport } from './BacktestReport.js'
import { DetailPanel } from '../DetailPanel.js'
import {
  pct,
  verification,
  participation,
  instant,
  ruleLabels,
  previewState,
  type Strategy,
  type StrategyView,
  type Edit,
  actionLabels,
  runLabels,
} from './model.js'
import css from '../Business.module.css'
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
  const ownPreview = preview.strategy_id === s.id
  return (
    <DetailPanel title={`${s.name} · 验证记录`} close={close}>
      <p>
        {s.securities.map((x) => x.name).join('、')} · {ruleLabels[s.kind]} ·{' '}
        {participation[s.status]} · {verification[s.verification_status]}
      </p>
      {s.rationale && <p>{s.rationale}</p>}
      <p>
        {s.securities
          .map((x) => `${x.instrument_key || x.code} · ${x.attributes?.asset_type || '旧身份'}`)
          .join('、')}
      </p>
      <p>{s.rule_semantics || 'legacy规则：沿原版本，未按v2改写'}</p>
      {s.asset_pool && (
        <p>
          动态资产池 · {s.securities.length} 只候选 · 每 {s.asset_pool.rebalance_days} 个交易日按{' '}
          {s.asset_pool.ranking_days} 日动量重排 · 等权持有前 {s.asset_pool.top_n} 只 · legacy
          无费用口径
        </p>
      )}
      <dl className={css.metrics}>
        <div>
          影子收益 <b>{pct(attr?.return_pct)}</b>
        </div>
        <div>
          最大回撤 <b>{pct(attr?.max_drawdown_pct)}</b>
        </div>
        <div>
          已平仓模拟 <b>{attr?.closed_trades ?? '—'} 笔</b>
        </div>
      </dl>
      <div className={css.tools}>
        {['backtest', 'shadow', 'evolve'].map((action) => (
          <button
            key={action}
            disabled={action !== 'backtest' && s.status !== 'active'}
            onClick={() => edit({ action, strategy: s })}
          >
            {actionLabels[action]}
          </button>
        ))}
        <button onClick={() => edit({ action: 'signal_policy', strategy: s })}>信号闭环设置</button>
      </div>
      <h3>策略研究持仓</h3>
      <p>
        {s.execution_policy?.paper_trade
          ? '自动更新开启；仅维护策略虚拟仓位，不修改真实持仓。'
          : '自动更新关闭。'}{' '}
        {s.execution_policy?.signal_notifications
          ? '买卖信号会按当前提醒渠道通知。'
          : '买卖信号不发送提醒。'}{' '}
        {s.execution_policy?.evolution_notifications
          ? s.execution_policy?.auto_apply_evolution
            ? '自进化结果会由程序核验后自动应用，并在应用内保留结果通知。'
            : '自进化结果生成后会在应用内提醒确认，不会自动应用。'
          : '自进化结果不在应用内提醒。'}
      </p>
      {!positions.length ? (
        <p>尚未形成策略研究持仓。完成回测并推进影子验证后，下一交易日开盘信号会写入这里。</p>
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
      <h3>近期买卖信号</h3>
      {!signals.length ? (
        <p>尚无已执行的模拟买卖信号。</p>
      ) : (
        signals.slice(0, 20).map((signal) => (
          <article key={signal.id}>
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
              {signal.realized_pnl == null ? '' : ` · 已实现 ${signal.realized_pnl.toFixed(2)} 元`}{' '}
              · 通知{' '}
              {signal.notifications.length
                ? signal.notifications.map((n) => `${n.channel}:${n.status}`).join('、')
                : signal.notification_state}
            </small>
          </article>
        ))
      )}
      {s.status === 'candidate' && <p className={css.note}>先完成回测，再开始影子验证。</p>}
      <h3>样本内与样本外</h3>
      {!s.backtest?.out_of_sample ? (
        <p>尚未完成回测。</p>
      ) : (
        <>
          <p>{s.backtest.reason}</p>
          <div className={css.tableWrap}>
            <table className={css.table}>
              <thead>
                <tr>
                  <th>范围</th>
                  <th>成交数</th>
                  <th>胜率</th>
                  <th>平均成交收益</th>
                  <th>组合收益</th>
                  <th>组合最大回撤</th>
                </tr>
              </thead>
              <tbody>
                {[
                  ['样本内', 'in_sample'],
                  ['样本外', 'out_of_sample'],
                ].map(([name, key]) => {
                  const r = s.backtest[key]
                  return (
                    <tr key={key}>
                      <td>{name}</td>
                      <td>{r?.n_evaluated ?? '—'}</td>
                      <td>{pct(r?.win_rate_pct)}</td>
                      <td>{pct(r?.avg_simulated_return_pct)}</td>
                      <td>{pct(r?.portfolio?.portfolio_return_pct)}</td>
                      <td>{pct(r?.portfolio?.portfolio_max_drawdown_pct)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      <BacktestReport report={s.backtest} />
      <h3>进化预案</h3>
      <p>{ownPreview ? previewState(preview) : '尚未生成这项策略的预案。'}</p>
      {ownPreview &&
        preview.actions?.map((a: any, i: number) => (
          <p key={i}>
            <strong>
              {(
                { promote: '升级', demote: '观察', retire: '停止', mutate: '生成新候选' } as Record<
                  string,
                  string
                >
              )[a.type] ?? '候选动作'}
            </strong>{' '}
            · {a.reason || a.name}
          </p>
        ))}
      {ownPreview && preview.valid && preview.actions?.length > 0 && (
        <button
          onClick={() => edit({ action: 'apply', strategy: s, token: preview.preview_token })}
        >
          查看并确认应用
        </button>
      )}
      <h3>运行与行情依据</h3>
      {!runs.length && <p>尚无运行记录。</p>}
      {runs.map((r) => (
        <details key={r.id}>
          <summary>
            {actionLabels[r.action]} · {runLabels[r.status]} · {instant(r.created_at)}
          </summary>
          {r.result?.backtest?.reason && <p>{r.result.backtest.reason}</p>}
          <BacktestReport report={r.result?.backtest} />
          {r.result?.evolution && (
            <p>
              {r.result.evolution.data_note ||
                (r.result.evolution.actions?.length
                  ? `${r.result.evolution.actions.length} 项候选动作；${r.result.evolution.applied ? '已应用' : '尚未应用'}`
                  : '当前没有调整动作')}
            </p>
          )}
          {r.result?.snapshot && (
            <p>
              影子净值 {Number(r.result.snapshot.nav).toFixed(6)} · 起点{' '}
              {r.result.snapshot.track_from}
              <br />
              {r.result.snapshot.breakpoint_reason} · 单边佣金{' '}
              {r.result.snapshot.costs?.commission_bps ?? 'legacy无费用'}bps
              <br />
              {r.result.regime_record?.regime === 'unknown'
                ? '环境未知；基础影子继续，不据此冬眠或召回。'
                : ''}
            </p>
          )}
          {r.result?.skipped && <p>{r.result.skipped}</p>}
          {r.error && <p role="alert">{r.error}</p>}
          {r.evidence.map((ev: any, i: number) => (
            <p key={i}>
              {s.securities.find((x) => x.code === ev.code)?.name || '市场基准'} · {ev.source}
              <br />
              {ev.actual_window?.join(' — ')} · {ev.bars} 根日线 ·{' '}
              {ev.adjustment === 'qfq' ? '前复权' : '原始口径'}
              <br />
              {ev.price_type || 'legacy行情'} · 量单位 {ev.volume_unit || 'unknown'} ·{' '}
              {ev.data_mode === 'real'
                ? '真实来源'
                : ev.data_mode === 'controlled'
                  ? '受控样本'
                  : '旧口径'}
              <br />
              缺口 {ev.gaps?.status || '未知'} · {ev.gaps?.missing_sessions?.length ?? '—'}{' '}
              个缺失交易日
              <br />
              采集于 {instant(ev.fetched_at)}
            </p>
          ))}
          <small>运行编号：{r.id}</small>
        </details>
      ))}
      <details>
        <summary>规则参数与模拟口径</summary>
        <p>
          {Object.entries(s.params)
            .map(([k, v]) => `${k}: ${v}`)
            .join(' · ')}
        </p>
        <p>{view.model_note}</p>
        <p>
          定义 {s.definition_version || 'legacy'} · {s.rule_semantics_version || 'legacy规则'} ·{' '}
          {s.engine_version || 'legacy engine'} · {s.cost_model_version || 'legacy无费用'} ·{' '}
          {s.data_contract_version || 'legacy数据'}
          <br />
          策略版本 {s.revision} · 更新于 {instant(s.updated_at)}
        </p>
      </details>
      {s.status !== 'retired' && (
        <p>
          <button onClick={() => edit({ action: 'retire', strategy: s })}>停止这项策略验证</button>
        </p>
      )}
    </DetailPanel>
  )
}
