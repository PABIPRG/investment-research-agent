import { identityLabel } from './types.js'
import type { ReactNode } from 'react'
import business from '../Business.module.css'
import panel from '../shared/Panel.module.css'
import css from '../Investment.module.css'
import { holdingCost, money, recordedName, securityName } from '../business-model.js'
import type { MandateView } from '../mandates/model.js'
import { accountAmount } from './account-model.js'
import { EyeToggle } from './EyeToggle.js'
import { useAccount } from './useAccount.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { MASK, useHideAmount } from './useHideAmount.js'
import { ValueSkeleton } from '../shared/ValueSkeleton.js'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import {
  quantityUnit,
  date,
  fmt,
  type EditTarget,
  type Facts,
  type Position,
  type Trade,
} from './types.js'
const holdingCols: ColKind[] = [
  'wide',
  'metric',
  'compact',
  'compact',
  'compact',
  'metric',
  'wide',
  'actions',
]
export function HoldingsTable({
  facts,
  query,
  edit,
  mandates = [],
  relationError = false,
  relationLoading = false,
  visit,
  toolbar,
}: {
  facts: Facts
  query: string
  edit: (target: EditTarget) => void
  mandates?: MandateView[]
  relationError?: boolean
  relationLoading?: boolean
  visit?: (mandate: string) => void
  toolbar?: ReactNode
}) {
  const search = (x: { ticker: string; name?: string; display_name?: string | null }) =>
    `${x.ticker} ${x.display_name || x.name || ''}`
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  const tracking = (ticker: string) =>
    mandates.filter((m) => m.revision.scope.entity_id.endsWith(':' + ticker))
  const referencing = mandates.filter(
    (m) => m.investment_collection?.collection === 'holdings' && m.mandate.status !== 'ended',
  )
  const holdings = facts.holdings.filter(search),
    watchlist = facts.watchlist.filter(search),
    trades = facts.trades.filter((t) => search({ ...t, name: recordedName(facts, t.ticker) }))
  const begin = (kind: 'holding' | 'trade' | 'revision', position?: Position, trade?: Trade) =>
    edit({ kind, position, trade })
  const { account, error: accountError, loading: accountLoading } = useAccount()
  const [hidden] = useHideAmount()
  const amount = (key: 'market_value' | 'daily_pnl') =>
    hidden ? (
      MASK
    ) : accountLoading && !account ? (
      <ValueSkeleton width="72px" label="正在加载金额" />
    ) : accountError || !account ? (
      '—'
    ) : (
      accountAmount(account[key], false, accountError)
    )
  return (
    <section aria-label="持仓明细">
      <div className={`${panel.panel} ${css.kpiPanel}`}>
        <dl className={css.kpiStrip}>
          <div>
            <dt className={css.kpiLabelRow} title={account?.market_value.reason}>
              <span>持仓市值（元）</span>
              <EyeToggle />
            </dt>
            <dd>{amount('market_value')}</dd>
          </div>
          <div>
            <dt>持仓成本（元）</dt>
            <dd>{hidden ? MASK : money(facts.holdings.length ? holdingCost(facts) : 0)}</dd>
          </div>
          <div>
            <dt title={account?.daily_pnl.reason}>今日盈亏（元）</dt>
            <dd>{amount('daily_pnl')}</dd>
          </div>
          <div>
            <dt>单独跟踪</dt>
            <dd>
              {relationLoading ? (
                <ValueSkeleton width="44px" label="正在加载跟踪数" />
              ) : relationError ? (
                '—'
              ) : (
                `${holdings.filter((p) => tracking(p.ticker).length).length} / ${holdings.length}`
              )}
            </dd>
          </div>
        </dl>
        {!relationLoading && !relationError && referencing.length > 0 && (
          <p className={css.kpiNote}>整体持仓被 {referencing.length} 项委托作为研究参考</p>
        )}
      </div>
      <div className={panel.panel}>
        {toolbar}
        <div className={`${business.tableWrap} ${panel.bleed}`}>
          <table
            className={`${business.table} ${business.stickyActions}`}
            style={{ minWidth: tableMinWidth(holdingCols) }}
          >
            <TableCols cols={holdingCols} />
            <thead>
              <tr>
                {[
                  '证券',
                  '数量 / 成本',
                  '现价 / 涨跌',
                  '市值 / 占比',
                  '浮盈 / 收益率',
                  '来源 / 确认时间',
                  '研究关联',
                  '操作',
                ].map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {!holdings.length && (
                <tr>
                  <td colSpan={8} className={business.empty}>
                    {query ? (
                      '没有匹配的持仓，可清除搜索。'
                    ) : (
                      <div className={business.emptyAction}>
                        <strong>
                          {facts.holdings_status === 'not_recorded'
                            ? '还没有记录持仓'
                            : '已记录的持仓为空'}
                        </strong>
                        <span>记录后，火火研究时会结合你的仓位；也可以在对话里直接告诉火火。</span>
                        <button data-variant="primary" onClick={() => begin('holding')}>
                          添加持仓
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              )}
              {holdings.map((p) => (
                <tr
                  key={p.ticker}
                  data-huohuo-context={serializeEntityContext({
                    kind: 'security',
                    code: p.ticker,
                    name: securityName(p.ticker, p.display_name, p.name),
                  })}
                >
                  <td>
                    <ExpandableText
                      text={securityName(p.ticker, p.display_name, p.name)}
                      label="证券名称"
                      lines={2}
                      tone="strong"
                      title={
                        p.name_source === 'security_directory'
                          ? '证券目录补充的展示名称；原始投资记录保持不变'
                          : undefined
                      }
                    />
                    <small>
                      {p.ticker}
                      {identityLabel(p) ? ` · ${identityLabel(p)}` : ''}
                    </small>
                  </td>
                  <td>
                    {hidden ? MASK : `${fmt(p.quantity)} ${quantityUnit(p)}`}
                    <small>{hidden ? MASK : `${money(p.cost_price)} 元/${quantityUnit(p)}`}</small>
                  </td>
                  <td>
                    —<small>暂无报价</small>
                  </td>
                  <td>
                    —<small>—</small>
                  </td>
                  <td>
                    —<small>—</small>
                  </td>
                  <td>
                    用户记录<small>{date(p.position_time)}</small>
                  </td>
                  <td>
                    {relationLoading ? (
                      '正在更新关联…'
                    ) : relationError ? (
                      '关联暂未读取'
                    ) : tracking(p.ticker).length ? (
                      tracking(p.ticker).map((m, i) => (
                        <button
                          title={m.revision.goal}
                          key={m.mandate.mandate_id}
                          onClick={() => visit?.(m.mandate.mandate_id)}
                        >
                          查看委托{i ? ` ${i + 1}` : ''}
                        </button>
                      ))
                    ) : referencing.length ? (
                      <>
                        未单独跟踪
                        <small>整体持仓已作为研究参考</small>
                      </>
                    ) : (
                      '未单独跟踪'
                    )}
                  </td>
                  <td>
                    <button disabled={false} onClick={() => begin('holding', p)}>
                      校正
                    </button>
                    <button disabled={false} onClick={() => begin('trade', p)}>
                      录入成交
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <details className={css.note}>
          <summary>说明</summary>
          直接修改持仓不会记为成交。暂无行情时显示“—”，持仓成本不代表当前市值或收益。
        </details>
      </div>
    </section>
  )
}
