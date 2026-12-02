import { BacktestReport } from './BacktestReport.js'
import {
  actionLabels,
  instant,
  paramLabels,
  pct,
  previewState,
  runLabels,
  type Edit,
  type Run,
  type Strategy,
  type StrategyView,
} from './model.js'
import css from '../Business.module.css'
import local from './StrategyDetails.module.css'

const proposalTypeLabels: Record<string, string> = {
  promote: '升级',
  demote: '观察',
  retire: '停止',
  mutate: '生成新候选',
}

export function StrategyDetailRecords({
  strategy: s,
  view,
  runs,
  preview,
  ownPreview,
  edit,
}: {
  strategy: Strategy
  view: StrategyView
  runs: readonly Run[]
  preview: any
  ownPreview: boolean
  edit: (e: Edit) => void
}) {
  const paramSummary = Object.entries(s.params)
    .map(([k, v]) => `${paramLabels[k] || k}: ${v}`)
    .join(' · ')
  return (
    <>
      <section className={local.section}>
        <div className={local.sectionHead}>
          <h3>样本内与样本外回测</h3>
          <span className={local.pill}>{s.backtest?.out_of_sample ? '已完成回测' : '待回测'}</span>
        </div>
        {!s.backtest?.out_of_sample ? (
          <p className={local.emptyNote}>
            尚未完成回测。点击上方「运行回测」可查看历史样本内/样本外收益、胜率与回撤对比。
          </p>
        ) : (
          <>
            <p className={local.policyNote}>{s.backtest.reason}</p>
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
      </section>

      <section className={local.section}>
        <div className={local.sectionHead}>
          <h3>进化预案</h3>
          <span className={local.pill}>{ownPreview ? previewState(preview) : '尚无预案'}</span>
        </div>
        {!ownPreview ? (
          <p className={local.emptyNote}>
            尚未生成这项策略的进化预案。运行回测并积累影子验证数据后，可点击上方「生成进化预案」评估升级、降级或衍生候选。
          </p>
        ) : (
          <div className={local.actionList}>
            {preview.actions?.map((a: any, i: number) => (
              <p key={i}>
                <strong>{proposalTypeLabels[a.type] ?? '候选动作'}</strong> · {a.reason || a.name}
              </p>
            ))}
            {preview.valid && preview.actions?.length > 0 && (
              <div>
                <button
                  data-variant="primary"
                  onClick={() =>
                    edit({ action: 'apply', strategy: s, token: preview.preview_token })
                  }
                >
                  查看并确认应用
                </button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className={local.section}>
        <div className={local.sectionHead}>
          <h3>运行与行情依据</h3>
          <span className={local.pill}>{runs.length} 条记录</span>
        </div>
        {!runs.length ? (
          <p className={local.emptyNote}>尚无运行记录。</p>
        ) : (
          <div className={local.runList}>
            {runs.map((r) => (
              <details className={local.disclosure} key={r.id}>
                <summary>
                  {actionLabels[r.action]} · {runLabels[r.status]} · {instant(r.created_at)}
                </summary>
                <div className={local.disclosureBody}>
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
                      {r.result.snapshot.track_from} · {r.result.snapshot.breakpoint_reason} ·
                      单边佣金 {r.result.snapshot.costs?.commission_bps ?? 'legacy无费用'}bps
                      {r.result.regime_record?.regime === 'unknown'
                        ? '（环境未知；基础影子继续，不据此冬眠或召回）'
                        : ''}
                    </p>
                  )}
                  {r.result?.skipped && <p>{r.result.skipped}</p>}
                  {r.error && <p role="alert">{r.error}</p>}
                  {r.evidence.map((ev: any, i: number) => (
                    <p key={i}>
                      {s.securities.find((x) => x.code === ev.code)?.name || '市场基准'} ·{' '}
                      {ev.source} · {ev.actual_window?.join(' — ')} · {ev.bars} 根日线（
                      {ev.adjustment === 'qfq' ? '前复权' : '原始口径'}，
                      {ev.data_mode === 'real'
                        ? '真实来源'
                        : ev.data_mode === 'controlled'
                          ? '受控样本'
                          : '旧口径'}
                      ，缺口 {ev.gaps?.status || '未知'} /{' '}
                      {ev.gaps?.missing_sessions?.length ?? '—'} 个缺失交易日，采集于{' '}
                      {instant(ev.fetched_at)}）
                    </p>
                  ))}
                  <small>运行编号：{r.id}</small>
                </div>
              </details>
            ))}
          </div>
        )}
      </section>

      <details className={local.disclosure}>
        <summary>规则参数与版本口径（版本 {s.revision}）</summary>
        <div className={local.disclosureBody}>
          <dl className={local.kvGrid}>
            <div>
              <dt>规则参数</dt>
              <dd>{paramSummary || '—'}</dd>
            </div>
            <div>
              <dt>证券身份</dt>
              <dd>
                {s.securities
                  .map(
                    (x) =>
                      `${x.instrument_key || x.code}（${x.attributes?.asset_type || '旧身份'}）`,
                  )
                  .join('、')}
              </dd>
            </div>
            <div>
              <dt>规则口径</dt>
              <dd>{s.rule_semantics || '沿用原版本规则，未按 v2 改写'}</dd>
            </div>
            <div>
              <dt>版本与更新</dt>
              <dd>
                策略版本 {s.revision} · 更新于 {instant(s.updated_at)}
              </dd>
            </div>
            <div>
              <dt>引擎与数据契约</dt>
              <dd>
                定义 {s.definition_version || 'legacy'} · {s.rule_semantics_version || 'legacy规则'}{' '}
                · {s.engine_version || 'legacy engine'} · {s.cost_model_version || 'legacy无费用'} ·{' '}
                {s.data_contract_version || 'legacy数据'}
              </dd>
            </div>
            {view.model_note && (
              <div>
                <dt>模型说明</dt>
                <dd>{view.model_note}</dd>
              </div>
            )}
          </dl>
        </div>
      </details>
    </>
  )
}
