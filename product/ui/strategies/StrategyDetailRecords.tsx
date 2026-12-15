import { ReturnValue } from './ReturnValue.js'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { StatusTag } from '../shared/StatusTag.js'
import { OutdatedProposal } from './StrategyLifecycle.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import { backtestRecordState, strategyRuleSummary } from './strategy-records.js'
import {
  StrategyEvolutionHistory,
  evolutionReason,
  evolutionStateLabel,
} from './StrategyEvolutionHistory.js'
import { BacktestReport } from './BacktestReport.js'
import {
  actionLabels,
  instant,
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
  promote: '建议升级',
  demote: '建议观察',
  retire: '建议停止',
  mutate: '建议生成候选',
}

const samplesFields = ['范围', '成交数', '胜率', '平均成交收益', '组合收益', '组合最大回撤']
export function StrategyDetailRecords({
  strategy: s,
  view,
  runs,
  preview,
  item,
  primary,
  edit,
  section,
}: {
  section: 'evolution' | 'rules'
  item: StrategyInventoryItem
  primary: () => void
  strategy: Strategy
  view: StrategyView
  runs: readonly Run[]
  preview: any
  edit: (e: Edit) => void
}) {
  const backtest = backtestRecordState(s)
  const actionable = item.actionCount > 0 && !item.runningAction
  return (
    <>
      {section === 'evolution' && preview.actions?.length > 0 && (
        <section className={local.section}>
          <div className={local.sectionHead}>
            <h3>进化预案</h3>
            {item.outdated ? (
              <OutdatedProposal item={item} primary={primary} />
            ) : (
              <StatusTag tone={actionable ? 'warn' : 'muted'}>
                {previewState(preview.preview_status)}
              </StatusTag>
            )}
          </div>
          <div className={local.actionList}>
            {preview.actions?.map((a: any, i: number) => (
              <p key={i}>
                <strong>
                  {item.outdated && '上次'}
                  {proposalTypeLabels[a.type] ?? '候选动作'}
                </strong>{' '}
                {actionable && a.sid === s.id && a.type === 'promote' && s.evolve?.state === 'watch'
                  ? '观察中 → 跟踪中'
                  : a.from && a.to
                    ? `${evolutionStateLabel(a.from)} → ${evolutionStateLabel(a.to)}`
                    : a.name}
                {a.reason ? ` · ${evolutionReason(a.reason)}` : ''}
              </p>
            ))}
            {actionable && (
              <div>
                <Button
                  variant="primary"
                  onClick={() =>
                    edit({ action: 'apply', strategy: s, token: preview.preview_token })
                  }
                >
                  查看并确认应用
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      {section === 'rules' && (
        <section aria-label="策略规则说明">
          <h3>{strategyRuleSummary(s)}</h3>
          {s.rationale && <p>{s.rationale}</p>}
        </section>
      )}
      {section === 'rules' && (
        <details data-backtest-report className={local.disclosure}>
          <summary>样本内与样本外回测 · {backtest.label}</summary>
          <div className={local.disclosureBody}>
            {!backtest.hasReport ? (
              <p className={local.emptyNote}>{backtest.missing}</p>
            ) : (
              <>
                <p className={local.policyNote}>{s.backtest.reason}</p>
                <div className={css.tableWrap}>
                  <table data-records="samples" className={css.table}>
                    <thead>
                      <tr>
                        {samplesFields.map((label) => (
                          <th key={label}>{label}</th>
                        ))}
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
                            <td data-label={samplesFields[1]}>{r?.n_evaluated ?? '—'}</td>
                            <td data-label={samplesFields[2]}>{pct(r?.win_rate_pct)}</td>
                            <td data-label={samplesFields[3]}>
                              <ReturnValue value={r?.avg_simulated_return_pct} />
                            </td>
                            <td data-label={samplesFields[4]}>
                              <ReturnValue value={r?.portfolio?.portfolio_return_pct} />
                            </td>
                            <td data-label={samplesFields[5]}>
                              {pct(r?.portfolio?.portfolio_max_drawdown_pct)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            <BacktestReport report={s.backtest} />
          </div>
        </details>
      )}

      {section === 'evolution' && (
        <StrategyEvolutionHistory
          strategy={s}
          runs={runs}
          currentPreviewToken={preview.actions?.length ? preview.preview_token : undefined}
        />
      )}
      {section === 'rules' && (
        <details data-run-history className={local.disclosure}>
          <summary>运行与行情依据 · {runs.length} 条</summary>
          <div className={local.disclosureBody}>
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
          </div>
        </details>
      )}

      {section === 'rules' && (
        <details className={local.disclosure}>
          <summary>规则参数与版本口径（版本 {s.revision}）</summary>
          <div className={local.disclosureBody}>
            <dl className={local.kvGrid}>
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
                  定义 {s.definition_version || 'legacy'} ·{' '}
                  {s.rule_semantics_version || 'legacy规则'} · {s.engine_version || 'legacy engine'}{' '}
                  · {s.cost_model_version || 'legacy无费用'} ·{' '}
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
      )}
    </>
  )
}
