import { ReturnValue } from './ReturnValue.js'
import { dataOrigin, marketCoverage, marketWindow, priceAdjustment } from './strategy-run.js'
import css from '../Business.module.css'

const comparisonFields = [
  '时段',
  '策略扣费前',
  '策略扣费后',
  '持有扣费前',
  '持有扣费后',
  '策略费用',
]
const sensitivityFields = ['每次佣金', '前段策略 / 持有', '后段策略 / 持有']
const rate = (n?: number) => (Number.isFinite(n) ? '万分之' + n : '未记录')

export function BacktestReport({ report: r }: { report: any }) {
  if (r?.rolling_oos || r?.condition_analysis) {
    const { total, checks } = r.condition_analysis ?? { total: 0, checks: [] }
    const rolling = r.rolling_oos
    const percent = (n: number | null) => (Number.isFinite(n) ? n + '%' : '暂无')
    const summary = (s: any) =>
      `样本外成交 ${s.n_evaluated} 笔，累计收益 ${percent(s.cumulative_return_pct)}，最大回撤 ${percent(s.max_drawdown_pct)}`
    return (
      <section>
        {rolling && (
          <details data-rolling-oos>
            <summary>
              分段样本外验证 ·{' '}
              {rolling.status === 'passed'
                ? '达标'
                : rolling.status === 'not_passed'
                  ? '未达标'
                  : '样本不足'}
            </summary>
            <p>
              后段按交易日分三段，每段从空仓开始。每段至少成交两笔，且至少两段累计收益为正，才满足晋级的这一项要求。
            </p>
            {rolling.windows.map((w: any) => (
              <p key={w.start}>
                {w.start} 至 {w.end} · {summary(w)}
              </p>
            ))}
          </details>
        )}
        {total > 0 && (
          <>
            <p>原规则 · {summary(r.out_of_sample)}</p>
            {checks.map((trial: any, index: number) => (
              <p key={index}>
                去掉「{trial.removed}」后，{summary(trial.out_of_sample)}
              </p>
            ))}
            <p>
              已对照 {checks.length} / {total}{' '}
              个顶层条件。每次只去掉一个条件，沿用同一份行情和费率。
              重复使用同一段样本，只供研究，未修改策略。
            </p>
          </>
        )}
      </section>
    )
  }
  if (!r?.net) return null
  return (
    <section>
      <h3>和一直持有相比，收益怎么样？</h3>
      <p>
        {dataOrigin(r.data_mode)} ·
        用相同的资金和费率，在每段开始时买入相同的证券，一直持有到这段结束。
      </p>
      {r.costs && (
        <p>
          每次买卖的模拟佣金 {rate(r.costs.commission_bps)} · 预计成交价偏差（滑点）{' '}
          {rate(r.costs.slippage_bps)} · 卖出税费 {rate(r.costs.sell_tax_bps)}
        </p>
      )}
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
              ['前段', 'in'],
              ['后段', 'out'],
            ].map(([name, key]) => {
              const fees = r.net[key]?.fees
              return (
                <tr key={key}>
                  <td>{name}</td>
                  {[r.gross, r.net, r.buy_and_hold?.gross, r.buy_and_hold?.net].map((series, i) => (
                    <td key={comparisonFields[i + 1]} data-label={comparisonFields[i + 1]}>
                      <ReturnValue
                        value={series?.[key]?.summary?.portfolio?.portfolio_return_pct}
                      />
                    </td>
                  ))}
                  <td data-label={comparisonFields[5]}>
                    {Number.isFinite(fees) ? fees.toFixed(2) + ' 元' : '—'}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!!r.cost_sensitivity?.length && (
        <details>
          <summary>换一种佣金费率，收益会变多少？</summary>
          <p>
            每列左边是策略收益，右边是一直持有的收益。这里只改变佣金，滑点都按零计算，卖出税费沿用本次设置。
          </p>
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
                    <td>{rate(x.single_side_bps)}</td>
                    {['in', 'out'].map((key, index) => (
                      <td key={key} data-label={sensitivityFields[index + 1]} data-wide>
                        <ReturnValue value={x.strategy?.[key]?.portfolio_return_pct} /> /{' '}
                        <ReturnValue value={x.buy_and_hold?.[key]?.portfolio_return_pct} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <details>
        <summary>查看行情来源和计算细节</summary>
        <p>{[r.engine_version, r.cost_model_version].filter(Boolean).join(' · ')}</p>
        {r.sources?.map((s: any, i: number) => (
          <div key={s.instrument_key ?? i}>
            <p>
              {s.instrument_key || s.code || '行情数据'} · {s.source || s.provider || '来源未记录'}{' '}
              · {priceAdjustment(s.adjustment)}
            </p>
            <p>
              {marketWindow(s)}
              {marketCoverage(s.gaps)}。
            </p>
            {s.volume_unit && <p>成交量单位 · {s.volume_unit}</p>}
            {[s.volume_note, s.snapshot_note].filter(Boolean).map((text: string) => (
              <p key={text}>{text}</p>
            ))}
          </div>
        ))}
        {[
          r.cost_note,
          r.buy_and_hold?.method,
          r.price_note,
          r.benchmark?.note,
          r.sample_split?.note,
        ]
          .filter(Boolean)
          .map((note: string) => (
            <p key={note}>{note}</p>
          ))}
      </details>
    </section>
  )
}
