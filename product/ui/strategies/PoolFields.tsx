import form from '../Form.module.css'

export type AssetPoolDraft = {
  top_n: number
  rebalance_days: number
  ranking_days: number
  weighting: 'equal'
}

/** 动态资产池参数表单；纯展示，状态仍由 StrategyForm 持有。 */
export function PoolFields({
  pool,
  setPool,
  busy,
}: {
  pool: AssetPoolDraft
  setPool: (next: AssetPoolDraft) => void
  busy: boolean
}) {
  return (
    <div className={form.grid}>
      <label>
        最多持仓数
        <input
          type="number"
          min={1}
          max={10}
          required
          value={pool.top_n}
          disabled={busy}
          onChange={(event) => setPool({ ...pool, top_n: Number(event.target.value) })}
        />
      </label>
      <label>
        换股间隔（交易日）
        <input
          type="number"
          min={1}
          max={60}
          required
          value={pool.rebalance_days}
          disabled={busy}
          onChange={(event) => setPool({ ...pool, rebalance_days: Number(event.target.value) })}
        />
      </label>
      <label>
        动量排名窗口（交易日）
        <input
          type="number"
          min={2}
          max={120}
          required
          value={pool.ranking_days}
          disabled={busy}
          onChange={(event) => setPool({ ...pool, ranking_days: Number(event.target.value) })}
        />
      </label>
      <label>
        资金权重
        <input value="等权" disabled readOnly />
      </label>
    </div>
  )
}
