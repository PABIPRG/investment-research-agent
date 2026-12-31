import { ReturnValue } from './ReturnValue.js'
import {
  backtestRecordState,
  backtestExplanation,
  ruleExplanation,
  strategyRuleSummary,
} from './strategy-records.js'
import { BacktestReport } from './BacktestReport.js'
import { StrategyRunDetails } from './StrategyRunDetails.js'
import { instant, pct, ruleLabel, type Run, type Strategy, type StrategyView } from './model.js'
import styles from './StrategyRunDetails.module.css'
import css from '../Business.module.css'
import local from './StrategyDetails.module.css'

const samplesFields = ['行情时段', '模拟交易', '胜率', '平均每笔收益', '组合收益', '最大回撤']

export function BacktestDetails({
  strategy: s,
  expanded,
}: {
  strategy: Strategy
  expanded?: boolean
}) {
  const backtest = backtestRecordState(s)
  const explanation = backtestExplanation({
    ...s.backtest,
    verification_status: s.verification_status,
  })
  return (
    <details open={expanded} data-backtest-report className={local.disclosure}>
      <summary>回测结果 · {backtest.label}</summary>
      <div className={local.disclosureBody}>
        {backtest.completed && (
          <p>
            按时间把历史行情分成两段。前约 70% 用来观察策略表现，后约 30%
            单独检验。是否达标看后段表现。
          </p>
        )}
        {!backtest.hasReport ? (
          <p className={local.emptyNote}>{backtest.missing}</p>
        ) : (
          <>
            {explanation && <p>{explanation}</p>}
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
                    ['前段（样本内）', 'in_sample'],
                    ['后段（样本外）', 'out_of_sample'],
                  ].map(([name, key]) => {
                    const r = s.backtest[key]
                    return (
                      <tr key={key}>
                        <td>{name}</td>
                        <td data-label={samplesFields[1]}>
                          {r?.n_evaluated == null ? '—' : r.n_evaluated + ' 笔'}
                        </td>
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
            <BacktestReport report={s.backtest} />
          </>
        )}
      </div>
    </details>
  )
}

function SimulationDetails({ strategy: s, modelNote }: { strategy: Strategy; modelNote: string }) {
  const composed = s.kind === 'composable'
  const fees = s.definition_version === 2 && !s.asset_pool
  const versions = [
    ['策略定义', s.definition_version],
    ['规则', s.rule_semantics_version],
    ['模拟计算', s.engine_version],
    ['交易费用', s.cost_model_version],
    ['行情数据', s.data_contract_version],
  ].filter(([, v]) => v != null && v !== '')
  return (
    <details className={local.disclosure}>
      <summary>模拟交易是怎么算的</summary>
      <div className={local.disclosureBody}>
        <p>
          {composed
            ? '满足条件后在下一根 K 线开盘时模拟买入，按卖出条件的顺序和成交时间退出。'
            : '根据收盘后的信号，按下个交易日的开盘价模拟买卖。回测结束时按收盘价卖出剩余持仓，日常跟踪时会保留持仓。'}
        </p>
        <p>
          {composed
            ? '交易费用和可买卖的股数按组合规则计算。'
            : fees
              ? '模拟会扣除设定的交易费用。'
              : '这条策略按原规则计算，没有扣除交易费用。'}
          模拟没有完全考虑涨跌停、当天买入不能当天卖出等限制。实际交易结果可能不同。
        </p>
        <details>
          <summary>查看参数、版本和计算细节</summary>
          <dl className={local.kvGrid}>
            <div>
              <dt>跟踪对象</dt>
              <dd>
                {s.universe
                  ? `${s.universe.canonical_name}（纳入 ${s.universe.member_count} 只，来源 ${s.universe.source_member_count ?? s.universe.member_count} 只，时点 ${s.universe.as_of}）`
                  : s.securities
                      .map((x) => `${x.name}（${x.instrument_key || x.code}）`)
                      .join('、')}
              </dd>
            </div>
            <div>
              <dt>更新时间</dt>
              <dd>
                {instant(s.updated_at)} · 策略版本 {s.revision}
              </dd>
            </div>
            <div>
              <dt>规则参数</dt>
              <dd>{strategyRuleSummary(s)}</dd>
            </div>
            {s.rule_semantics && (
              <div>
                <dt>完整规则</dt>
                <dd>{s.rule_semantics}</dd>
              </div>
            )}
            {versions.length > 0 && (
              <div>
                <dt>各部分版本</dt>
                <dd>{versions.map(([key, v]) => key + ' ' + v).join(' · ')}</dd>
              </div>
            )}
          </dl>
          {modelNote && <p>{modelNote}</p>}
        </details>
      </div>
    </details>
  )
}

export function StrategyDetailRecords({
  strategy: s,
  view,
  runs,
}: {
  strategy: Strategy
  view: StrategyView
  runs: readonly Run[]
}) {
  const explanation = ruleExplanation(s)
  return (
    <>
      <section aria-label="策略规则说明" className={local.section}>
        <div className={local.sectionHead}>
          <h3>
            {explanation
              ? (s.asset_pool ? '定期换股 · ' : '') + ruleLabel(s) + '策略'
              : strategyRuleSummary(s)}
          </h3>
        </div>
        {explanation && <p className={styles.ruleText}>{explanation}</p>}
        {s.rationale && (
          <details className={styles.idea}>
            <summary>设计这条策略时的想法</summary>
            <p>{s.rationale}</p>
          </details>
        )}
      </section>
      <BacktestDetails strategy={s} />
      <StrategyRunDetails strategy={s} runs={runs} />
      <SimulationDetails strategy={s} modelNote={view.model_note} />
    </>
  )
}
