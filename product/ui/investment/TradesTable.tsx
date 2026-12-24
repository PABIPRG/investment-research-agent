import { beijingTradeTime } from '../../entities/presentation.js'
import { identityLabel, matchesInvestment } from './types.js'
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
const tradesFields = ['证券', '方向', '数量 / 价格', '发生 / 录入时间', '影响', '修订', '操作']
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
  const trades = facts.trades.filter((t) =>
    matchesInvestment(query, t, recordedName(facts, t.ticker)),
  )
  const begin = (kind: 'holding' | 'trade' | 'revision', position?: Position, trade?: Trade) =>
    edit({
      kind,
      position,
      trade,
      securityName: trade ? recordedName(facts, trade.ticker) : undefined,
    })
  return (
    <section aria-label="操作记录">
      <TableScroll
        className={panel.bleed}
        empty={
          !trades.length && (
            <div className={business.empty}>
              {query ? '没有匹配的成交记录。' : '尚无已记录成交。持仓校正记录在“修订历史”中。'}
            </div>
          )
        }
        stickyFirst
        stickyActions
      >
        <table
          data-records="trades"
          className={business.table}
          style={{ minWidth: tableMinWidth(tradeCols) }}
        >
          <TableCols cols={tradeCols} />
          <thead>
            <tr>
              {tradesFields.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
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
                    {t.position_ticker &&
                      t.position_ticker !== t.ticker &&
                      ' · 现代码 ' + t.position_ticker}
                  </small>
                </td>
                <td data-label={tradesFields[1]}>
                  {t.voided ? '已撤销' : t.side === 'buy' ? '买入' : '卖出'}
                </td>
                <td data-label={tradesFields[2]}>
                  {hidden ? MASK : `${fmt(t.quantity)} ${quantityUnit(t)}`}
                  <small>
                    {hidden ? (
                      MASK
                    ) : (
                      <>
                        {money(t.price)} 元<span data-separator> · </span>
                        <span data-fee>费用 {money(t.fees)} 元</span>
                      </>
                    )}
                  </small>
                </td>
                <td data-label={tradesFields[3]} data-wide>
                  {t.exchange === 'BSE' ? beijingTradeTime(t.traded_at) : date(t.traded_at)}
                  <small>录入 {date(t.recorded_at)}</small>
                </td>
                <td data-label={tradesFields[4]}>{t.affects_holdings ? '计入持仓' : '只补记录'}</td>
                <td data-label={tradesFields[5]}>{t.revision_no || 0} 次</td>
                <td data-row-actions>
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
