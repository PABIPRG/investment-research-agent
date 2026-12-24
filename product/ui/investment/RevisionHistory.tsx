import business from '../Business.module.css'
import { TableScroll } from '../shared/TableScroll.js'
import panel from '../shared/Panel.module.css'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { TradeRevisionValues } from './TradeRevisionValues.js'
import { money, recordedName, securityName } from '../business-model.js'
import type { MandateView } from '../mandates/model.js'
import {
  quantityUnit,
  date,
  fmt,
  type EditTarget,
  type Facts,
  type Position,
  type Trade,
} from './types.js'
const revisionCols: ColKind[] = ['entity', 'metric', 'wide', 'wide']
const revisionFields = ['对象', '变更', '前后值', '原因 / 来源']
export function RevisionHistory({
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
  const search = (x: { ticker: string; name?: string }) =>
    `${x.ticker} ${x.name || ''}`.toLowerCase().includes(query.trim().toLowerCase())
  const holdings = facts.holdings.filter(search),
    watchlist = facts.watchlist.filter(search),
    trades = facts.trades.filter((t) => search({ ...t, name: recordedName(facts, t.ticker) }))
  const begin = (kind: 'holding' | 'trade' | 'revision', position?: Position, trade?: Trade) =>
    edit({ kind, position, trade })
  return (
    <section aria-label="修订历史">
      <TableScroll
        className={panel.bleed}
        empty={
          !facts.corrections.length &&
          !facts.revisions.length && <div className={business.empty}>尚无校正或修订记录。</div>
        }
      >
        <table
          data-records="revision"
          className={business.table}
          style={{ minWidth: tableMinWidth(revisionCols) }}
        >
          <TableCols cols={revisionCols} />
          <thead>
            <tr>
              {revisionFields.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...facts.corrections].reverse().map((x, i) => (
              <tr key={'c' + i}>
                <td>
                  <ExpandableText
                    text={securityName(x.ticker, x.name)}
                    label="证券名称"
                    lines={1}
                    tone="strong"
                  />
                  <small>{x.ticker}</small>
                </td>
                <td data-label={revisionFields[1]}>
                  持仓校正<small>{date(x.recorded_at)}</small>
                </td>
                <td data-label={revisionFields[2]} data-wide>
                  {fmt(x.before?.quantity ?? 0)} → {fmt(x.after?.quantity ?? 0)}{' '}
                  {quantityUnit(x.after || x.before || x)}
                  <small>
                    成本 {money(x.before?.cost_price)} → {money(x.after?.cost_price)}
                  </small>
                </td>
                <td data-label={revisionFields[3]} data-wide>
                  <ExpandableText text={x.reason || '未填写原因'} label="校正原因" lines={2} />
                  <small>用户记录</small>
                </td>
              </tr>
            ))}
            {[...facts.revisions].reverse().map((x, i) => (
              <tr key={'r' + i}>
                <td>
                  <ExpandableText
                    text={recordedName(facts, x.previous?.ticker || '')}
                    label="证券名称"
                    lines={1}
                  />
                  <small>
                    {x.previous?.ticker}
                    {x.previous?.position_ticker && x.previous.position_ticker !== x.previous.ticker
                      ? ' · 现代码 ' + x.previous.position_ticker
                      : ''}
                  </small>
                </td>
                <td data-label={revisionFields[1]}>
                  成交修订 {x.revision_no}
                  <small>{date(x.revised_at)}</small>
                </td>
                <td data-label={revisionFields[2]} data-wide>
                  <details>
                    <summary>核对原记录与修订值</summary>
                    <TradeRevisionValues before={x.previous} after={x.amended} />
                  </details>
                </td>
                <td data-label={revisionFields[3]} data-wide>
                  <ExpandableText text={x.reason || '未填写原因'} label="修订原因" lines={2} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </section>
  )
}
