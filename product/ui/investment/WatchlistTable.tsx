import { identityLabel } from './types.js'
import business from '../Business.module.css'
import { TableScroll } from '../shared/TableScroll.js'
import panel from '../shared/Panel.module.css'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { recordedName, securityName } from '../business-model.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import type { MandateView } from '../mandates/model.js'
import { date, type EditTarget, type Facts, type Position, type Trade } from './types.js'
const watchlistCols: ColKind[] = ['entity', 'wide', 'metric', 'compact']
const watchlistFields = ['证券', '关注原因', '加入时间', '操作']
export function WatchlistTable({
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
    <section aria-label="自选明细">
      <TableScroll
        className={panel.bleed}
        empty={
          !watchlist.length && (
            <div className={business.empty}>
              {query ? '没有匹配的自选，可清除搜索。' : '暂无自选。'}
            </div>
          )
        }
        stickyFirst
        stickyActions
      >
        <table
          data-records="watchlist"
          className={business.table}
          style={{ minWidth: tableMinWidth(watchlistCols) }}
        >
          <TableCols cols={watchlistCols} />
          <thead>
            <tr>
              {watchlistFields.map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {watchlist.map((p) => (
              <tr
                key={p.ticker}
                data-huohuo-context={serializeEntityContext({
                  kind: 'security',
                  code: p.ticker,
                  name: securityName(p.ticker, p.name),
                })}
              >
                <td>
                  <ExpandableText
                    text={securityName(p.ticker, p.name)}
                    label="证券名称"
                    lines={1}
                    tone="strong"
                  />
                  <small>
                    {p.ticker}
                    {identityLabel(p) ? ` · ${identityLabel(p)}` : ''}
                  </small>
                </td>
                <td data-label={watchlistFields[1]} data-wide>
                  <ExpandableText text={p.reason || '未填写关注原因'} label="关注原因" lines={2} />
                </td>
                <td data-label={watchlistFields[2]}>{date(p.added_at)}</td>
                <td data-row-actions>
                  <button
                    disabled={false}
                    onClick={() => {
                      edit({ kind: 'remove', watch: p })
                    }}
                  >
                    移除自选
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
