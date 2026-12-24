import { identityLabel, matchesInvestment } from './types.js'
import type { ReactNode } from 'react'
import business from '../Business.module.css'
import { TableScroll } from '../shared/TableScroll.js'
import panel from '../shared/Panel.module.css'
import css from '../Investment.module.css'
import { holdingCost, money, securityName } from '../business-model.js'
import type { MandateView } from '../mandates/model.js'
import { accountAmount, holdingQuote } from './account-model.js'
import { useText } from '../i18n/useText.js'
import { sourceName } from '../shared/evidence-display.js'
import { EyeToggle } from './EyeToggle.js'
import { useAccount } from './useAccount.js'
import { SaveValuation } from './SaveValuation.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import { MASK, useHideAmount } from './useHideAmount.js'
import { ValueSkeleton } from '../shared/ValueSkeleton.js'
import { ExpandableText } from '../shared/ExpandableText.js'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { ResearchLinks } from './ResearchLinks.js'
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
  'medium',
  'compact',
  'metric',
  'narrow',
  'status',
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
  const t = useText()
  const holdingsFields = [
    '证券',
    '数量 / 成本',
    t('quote.heading'),
    '市值 / 占比',
    '浮盈 / 收益率',
    '来源 / 确认时间',
    '研究关联',
    '操作',
  ]
  const tracking = (ticker: string) =>
    mandates.filter((m) => m.revision.scope.entity_id.endsWith(':' + ticker))
  const referencing = mandates.filter(
    (m) => m.investment_collection?.collection === 'holdings' && m.mandate.status !== 'ended',
  )
  const holdings = facts.holdings.filter((row) => matchesInvestment(query, row))
  const begin = (kind: 'holding' | 'trade' | 'revision', position?: Position, trade?: Trade) =>
    edit({ kind, position, trade })
  const {
    account: snapshot,
    error: accountError,
    loading: accountLoading,
    refreshing,
    refresh,
  } = useAccount()
  const account = snapshot?.fact_version === facts.version && !accountError ? snapshot : undefined
  const [hidden] = useHideAmount()
  const quoteCell = (position: Position) => {
    const quote = holdingQuote(position, facts.version, snapshot, accountError, t)
    const source =
      quote.stale !== undefined && account?.sources.find((s) => s.code === position.ticker)
    const detail = source && !quote.stale ? account?.position_quotes?.[position.ticker] : undefined
    const percent = (v?: number | null) => (v == null ? '—' : money(v) + '%')
    return (
      <>
        <td data-label={holdingsFields[2]}>
          {hidden ? (
            MASK
          ) : (
            <span className={css.quote}>
              <span>{quote.price}</span>
              {quote.change && <span data-direction={quote.direction}>{quote.change}</span>}
            </span>
          )}
          <small data-stale={quote.stale || undefined}>{quote.status}</small>
        </td>
        <td data-label={holdingsFields[3]}>
          {hidden ? MASK : money(detail?.value)}
          <small>{hidden ? MASK : percent(detail?.weight_percent)}</small>
        </td>
        <td data-label={holdingsFields[4]}>
          {hidden ? MASK : money(detail?.profit)}
          <small>{hidden ? MASK : percent(detail?.profit_percent)}</small>
        </td>
        <td data-label={holdingsFields[5]} data-wide>
          用户记录<small>{date(position.position_time)}</small>
          {source && (
            <small title={source.as_of}>
              {sourceName(source.source)} · {source.instrument_key}
            </small>
          )}
        </td>
      </>
    )
  }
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
        {holdings.length > 0 && (
          <SaveValuation
            account={accountError ? undefined : account}
            refresh={refresh}
            busy={accountLoading || refreshing}
            key={account?.save_ticket?.signature ?? 'preview'}
          />
        )}
        {!relationLoading && !relationError && referencing.length > 0 && (
          <p className={css.kpiNote}>整体持仓被 {referencing.length} 项委托作为研究参考</p>
        )}
      </div>
      <div className={panel.panel}>
        {toolbar}
        <TableScroll
          className={panel.bleed}
          empty={
            !holdings.length && (
              <div className={business.empty}>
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
              </div>
            )
          }
          stickyFirst
          stickyActions
        >
          <table
            data-records="holdings"
            className={business.table}
            style={{ minWidth: tableMinWidth(holdingCols, 168) }}
          >
            <TableCols cols={holdingCols} />
            <thead>
              <tr>
                {holdingsFields.map((label) => (
                  <th key={label}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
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
                  <td data-label={holdingsFields[1]}>
                    {hidden ? MASK : `${fmt(p.quantity)} ${quantityUnit(p)}`}
                    <small>{hidden ? MASK : `${money(p.cost_price)} 元/${quantityUnit(p)}`}</small>
                  </td>
                  {quoteCell(p)}
                  <td data-label={holdingsFields[6]} data-wide>
                    {relationLoading ? (
                      '正在更新关联…'
                    ) : relationError ? (
                      '关联暂未读取'
                    ) : tracking(p.ticker).length ? (
                      <ResearchLinks mandates={tracking(p.ticker)} visit={visit} />
                    ) : referencing.length ? (
                      <>
                        未单独跟踪
                        <small>整体持仓已作为研究参考</small>
                      </>
                    ) : (
                      '未单独跟踪'
                    )}
                  </td>
                  <td data-row-actions>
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
        </TableScroll>
        <details className={css.note}>
          <summary>说明</summary>
          直接修改持仓不会记为成交。暂无行情时显示“—”，持仓成本不代表当前市值或收益。
        </details>
      </div>
    </section>
  )
}
