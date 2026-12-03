import { identityLabel } from './types.js'
import business from '../Business.module.css'
import { TableScroll } from '../shared/TableScroll.js'
import panel from '../shared/Panel.module.css'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { money, recordedName } from '../business-model.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import type { MandateView } from '../mandates/model.js'
import { MASK, useHideAmount } from './useHideAmount.js'
import {
  quantityUnit,
  date,
  fmt,
  type EditTarget,
  type Facts,
  type Position,
  type Trade,
} from './types.js'
const tradeCols: ColKind[] = ['wide', 'short', 'wide', 'wide', 'status', 'short', 'compact']
export function TradesTable({
  facts,
  query,
  edit,
  mandates = [],
  relationError = false,
  visit,
}: {
  facts: Facts
  query: string
  edit: (target: EditTarget) => void
  mandates?: MandateView[]
  relationError?: boolean
  visit?: (mandate: string) => void
}) {
  const [hidden] = useHideAmount()
  const search = (x: { ticker: string; name?: string }) =>
    `${x.ticker} ${x.name || ''}`.toLowerCase().includes(query.trim().toLowerCase())
  const holdings = facts.holdings.filter(search),
    watchlist = facts.watchlist.filter(search),
    trades = facts.trades.filter((t) => search({ ...t, name: recordedName(facts, t.ticker) }))
  const begin = (kind: 'holding' | 'trade' | 'revision', position?: Position, trade?: Trade) =>
    edit({
      kind,
      position,
      trade,
      securityName: trade ? recordedName(facts, trade.ticker) : undefined,
    })
  return (
    <section aria-label="操作记录">
      <TableScroll className={panel.bleed} stickyFirst stickyActions>
        <table className={business.table} style={{ minWidth: tableMinWidth(tradeCols) }}>
          <TableCols cols={tradeCols} />
          <thead>
            <tr>
              {['证券', '方向', '数量 / 价格', '发生 / 录入时间', '影响', '修订', '操作'].map(
                (label) => (
                  <th key={label}>{label}</th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {!trades.length && (
              <tr>
                <td colSpan={7} className={business.empty}>
                  {query ? '没有匹配的成交记录。' : '尚无已记录成交。持仓校正记录在“修订历史”中。'}
                </td>
              </tr>
            )}
            {[...trades].reverse().map((t) => (
              <tr
                key={t.request_id}
                data-huohuo-context={serializeEntityContext({
                  kind: 'security',
                  code: t.ticker,
                  name: recordedName(facts, t.ticker),
                })}
              >
                <td>
                  <ExpandableText
                    text={recordedName(facts, t.ticker)}
                    label="证券名称"
                    lines={1}
                    tone="strong"
                  />
                  <small>
                    {t.ticker}
                    {identityLabel(t) ? ` · ${identityLabel(t)}` : ''}
                  </small>
                </td>
                <td>{t.voided ? '已撤销' : t.side === 'buy' ? '买入' : '卖出'}</td>
                <td>
                  {hidden ? MASK : `${fmt(t.quantity)} ${quantityUnit(t)}`}
                  <small>{hidden ? MASK : `${money(t.price)} 元 · 费用 ${money(t.fees)} 元`}</small>
                </td>
                <td>
                  {date(t.traded_at)}
                  <small>录入 {date(t.recorded_at)}</small>
                </td>
                <td>{t.affects_holdings ? '计入持仓' : '只补记录'}</td>
                <td>{t.revision_no || 0} 次</td>
                <td>
                  <button disabled={t.voided} onClick={() => begin('revision', undefined, t)}>
                    查看与更正
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </section>
  )
}
