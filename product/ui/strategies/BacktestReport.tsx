import { ReturnValue } from './ReturnValue.js'
import css from '../Business.module.css'
const comparisonFields = ['范围', '策略gross', '策略net', '持有gross', '持有net', '策略费用']
const sensitivityFields = ['单边综合假设', '样本内策略 / 持有', '样本外策略 / 持有']
export function BacktestReport({ report: r }: { report: any }) {
  if (!r?.net) return null
  return (
    <section>
      <h3>同标的对照与费用</h3>
      <p>
        {r.data_mode?.includes('controlled') ? '含受控样本' : '真实场内历史'} · {r.engine_version} ·{' '}
        {r.cost_model_version}
      </p>
      <p>
        单边佣金 {r.costs.commission_bps}bps · 滑点 {r.costs.slippage_bps}bps · 卖出税假设{' '}
        {r.costs.sell_tax_bps}bps
      </p>
      <div className={css.tableWrap}>
        <table data-records="comparison" className={css.table}>
          <thead>
            <tr>
              {comparisonFields.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[
              ['样本内', 'in'],
              ['样本外', 'out'],
            ].map(([name, k]) => (
              <tr key={k}>
                <td>{name}</td>
                <td data-label={comparisonFields[1]}>
                  <ReturnValue value={r.gross[k].summary.portfolio.portfolio_return_pct} />
                </td>
                <td data-label={comparisonFields[2]}>
                  <ReturnValue value={r.net[k].summary.portfolio.portfolio_return_pct} />
                </td>
                <td data-label={comparisonFields[3]}>
                  <ReturnValue
                    value={r.buy_and_hold.gross[k].summary.portfolio.portfolio_return_pct}
                  />
                </td>
                <td data-label={comparisonFields[4]}>
                  <ReturnValue
                    value={r.buy_and_hold.net[k].summary.portfolio.portfolio_return_pct}
                  />
                </td>
                <td data-label={comparisonFields[5]}>{r.net[k].fees.toFixed(2)}元</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>0 / 5 / 10bps敏感性与口径</summary>
        <p>{r.cost_note}</p>
        <p>{r.buy_and_hold.method}</p>
        <div className={css.tableWrap}>
          <table data-records="sensitivity" className={css.table}>
            <thead>
              <tr>
                {sensitivityFields.map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.cost_sensitivity.map((x: any) => (
                <tr key={x.single_side_bps}>
                  <td>{x.single_side_bps}bps（税另列）</td>
                  <td data-label={sensitivityFields[1]} data-wide>
                    <ReturnValue value={x.strategy.in.portfolio_return_pct} /> /{' '}
                    <ReturnValue value={x.buy_and_hold.in.portfolio_return_pct} />
                  </td>
                  <td data-label={sensitivityFields[2]} data-wide>
                    <ReturnValue value={x.strategy.out.portfolio_return_pct} /> /{' '}
                    <ReturnValue value={x.buy_and_hold.out.portfolio_return_pct} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>{r.price_note}</p>
        <p>{r.benchmark.note}</p>
        <p>{r.sample_split.note}</p>
        {r.sources?.map((s: any) => (
          <p key={s.instrument_key}>
            {s.instrument_key} · {s.price_type} · {s.adjustment} · 量单位 {s.volume_unit}
            <br />
            {s.volume_note}
            <br />
            {s.snapshot_note}
            <br />
            日历 {s.calendar_status || 'unknown'} · 缺口 {s.gaps.status} · {s.bars}根 ·{' '}
            {s.actual_window.join(' — ')}
          </p>
        ))}
      </details>
    </section>
  )
}
