import { StatusTag } from '../shared/StatusTag.js'
import type { Strategy, StrategyPosition } from './model.js'
import css from '../Business.module.css'
import local from './StrategyDetails.module.css'

const positionsFields = ['证券', '数量', '平均成本', '最新价', '现金 / 权益', '状态']
export function StrategyPositions({
  strategy: s,
  positions,
}: {
  strategy: Strategy
  positions: StrategyPosition[]
}) {
  return (
    <details className={local.disclosure}>
      <summary>策略研究持仓 · {positions.length} 项</summary>
      <div className={local.disclosureBody}>
        <div className={local.sectionHead}>
          <h3>策略研究持仓</h3>
          <div className={local.sectionMeta}>
            <StatusTag tone={s.execution_policy?.paper_trade ? 'active' : 'muted'}>
              虚拟持仓：{s.execution_policy?.paper_trade ? '自动更新' : '已关闭'}
            </StatusTag>
            <StatusTag tone={s.execution_policy?.signal_notifications ? 'active' : 'muted'}>
              买卖信号：{s.execution_policy?.signal_notifications ? '按渠道提醒' : '不提醒'}
            </StatusTag>
            <StatusTag tone={s.execution_policy?.evolution_notifications ? 'active' : 'muted'}>
              自进化：
              {s.execution_policy?.evolution_notifications
                ? s.execution_policy?.auto_apply_evolution
                  ? '自动应用（仅应用内）'
                  : '应用内提醒确认'
                : '不提醒'}
            </StatusTag>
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
            <table data-records="positions" className={css.table}>
              <thead>
                <tr>
                  {positionsFields.map((label) => (
                    <th key={label}>{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => (
                  <tr key={p.symbol}>
                    <td>
                      {p.name}
                      <small>{p.symbol}</small>
                    </td>
                    <td data-label={positionsFields[1]}>
                      {p.quantity.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}
                    </td>
                    <td data-label={positionsFields[2]}>
                      {p.avg_cost == null ? '—' : `${p.avg_cost.toFixed(2)} 元`}
                    </td>
                    <td data-label={positionsFields[3]}>
                      {p.last_price == null ? '—' : `${p.last_price.toFixed(2)} 元`}
                    </td>
                    <td data-label={positionsFields[4]}>
                      {p.cash.toFixed(2)} / {p.equity.toFixed(2)} 元
                    </td>
                    <td data-label={positionsFields[5]} data-wide>
                      {p.status === 'holding' ? '模拟持仓' : '空仓'} · {p.updated_day}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  )
}
