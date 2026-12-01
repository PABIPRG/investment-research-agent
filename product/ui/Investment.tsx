import { ReadFeedback } from './shared/ReadFeedback.js'
import controls from './shared/Controls.module.css'
import { SearchInput } from './shared/SearchInput.js'
import { ReadStatus } from './shared/ReadStatus.js'
import page from './shared/Page.module.css'
import panel from './shared/Panel.module.css'
import { SlidingPill } from './shared/SlidingPill.js'
import { useDirectionalMotion } from './shared/ViewPanels.js'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import business from './Business.module.css'
import css from './Investment.module.css'
import { HoldingsTable } from './investment/HoldingsTable.js'
import { InvestmentEditor } from './investment/InvestmentEditor.js'
import { RevisionHistory } from './investment/RevisionHistory.js'
import { TradesTable } from './investment/TradesTable.js'
import { date, type EditTarget } from './investment/types.js'
import { useInvestment } from './investment/useInvestment.js'
import { WatchlistTable } from './investment/WatchlistTable.js'
import type { MandateView } from './mandates/model.js'
import { request } from './shared/api.js'
import { RiskPreference } from './investment/RiskPreference.js'
import { PersonalizationPage } from './personalization/PersonalizationPage.js'
import { PositionRiskPlans } from './investment/PositionRiskPlans.js'
const tabs = {
  holdings: '持仓',
  watchlist: '自选',
  trades: '操作记录',
  history: '修订历史',
  risk: '风险偏好',
  personal: '为我关注',
  protection: '持仓风险',
}
const tabOrder = Object.keys(tabs) as (keyof typeof tabs)[]
export function InvestmentPage({ visit }: { visit?: (mandate: string) => void }) {
  const root = useRef<HTMLElement>(null),
    tabList = useRef<HTMLDivElement>(null),
    tabBody = useRef<HTMLDivElement>(null)
  const [viewRefresh, setViewRefresh] = useState(0)
  const { facts, loading, refreshing, error, failure, refresh } = useInvestment()
  const [tab, setTab] = useState<keyof typeof tabs>('holdings'),
    [query, setQuery] = useState(''),
    [edit, setEdit] = useState<EditTarget>(),
    [notice, setNotice] = useState('')
  useDirectionalMotion(tabBody, tab, tabOrder)
  useEffect(() => {
    root.current?.scrollTo({ top: 0 })
  }, [tab])
  const [mandates, setMandates] = useState<MandateView[]>([]),
    [relationLoading, setRelationLoading] = useState(false),
    [relationError, setRelationError] = useState(false),
    [relationRefresh, setRelationRefresh] = useState(0)
  useEffect(() => {
    const abort = new AbortController()
    setRelationLoading(true)
    void request<{ items: MandateView[] }>('mandates', undefined, abort.signal)
      .then((data) => {
        if (!abort.signal.aborted) {
          setMandates(data.items)
          setRelationError(false)
          setRelationLoading(false)
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setRelationError(true)
          setRelationLoading(false)
        }
      })
    return () => abort.abort()
  }, [relationRefresh, facts?.version])
  const reload = () => {
    refresh()
    setViewRefresh((n) => n + 1)
    setRelationRefresh((n) => n + 1)
  }
  const select = (key: keyof typeof tabs) => {
    setTab(key)
    setQuery('')
    setNotice('')
  }
  const moveTab = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = Object.keys(tabs) as (keyof typeof tabs)[]
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = keys[(keys.indexOf(tab) + step + keys.length) % keys.length]
    select(next)
    const button = e.currentTarget.children[keys.indexOf(next)] as HTMLElement | undefined
    button?.focus()
    button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const common = facts ? { facts, query, edit: setEdit } : undefined
  const open = () => {
    setNotice('')
    setEdit({ kind: tab === 'watchlist' ? 'watchlist' : tab === 'trades' ? 'trade' : 'holding' })
  }
  const searchBox = (
    <div className={css.searchBox}>
      <SearchInput
        compact
        className={css.searchField}
        aria-label="搜索证券"
        value={query}
        placeholder="搜索证券名称或代码"
        onChange={(e) => setQuery(e.target.value)}
      />
      {query && (
        <button type="button" className={css.clearSearch} onClick={() => setQuery('')}>
          清除
        </button>
      )}
    </div>
  )
  const listHeader = (title: string, count: number, unit: string) => (
    <div className={css.tableBar}>
      <div className={css.tableTitle}>
        <h2>{title}</h2>
        <span>
          {count} {unit}
        </span>
      </div>
      {searchBox}
    </div>
  )
  return (
    <main
      ref={root}
      className={`${page.surface} ${business.page} ${css.page} ${controls.controls}`}
    >
      <header className={`${page.header} ${business.header}`}>
        <div>
          <h1>持仓与自选</h1>
        </div>
        <div className={business.tools}>
          {!['personal', 'protection'].includes(tab) && (
            <small className={business.note}>
              {facts
                ? facts.updated_at
                  ? `${date(facts.updated_at)} 更新`
                  : '尚无本地投资记录'
                : loading
                  ? '正在加载投资记录'
                  : '投资记录暂时无法显示'}
            </small>
          )}
          <button disabled={loading || refreshing} onClick={reload}>
            刷新
          </button>
          {!['history', 'risk', 'personal', 'protection'].includes(tab) && (
            <button data-variant="primary" disabled={!facts || loading} onClick={open}>
              {tab === 'watchlist' ? '添加自选' : tab === 'trades' ? '记录成交' : '添加持仓'}
            </button>
          )}
        </div>
      </header>
      <ReadFeedback
        error={error}
        failure={failure}
        subject="投资记录"
        hasData={!!facts}
        retry={reload}
        retrying={loading || refreshing}
      />
      {notice && (
        <p role="status" className={css.success}>
          {notice}
        </p>
      )}
      <div
        ref={tabList}
        className={`${page.views} ${css.tabNav}`}
        role="tablist"
        aria-label="投资记录分类"
        onKeyDown={moveTab}
      >
        <SlidingPill container={tabList} selected={tab} variant="underline" />
        {Object.entries(tabs).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={key === tab}
            tabIndex={key === tab ? 0 : -1}
            onClick={(e) => {
              select(key as keyof typeof tabs)
              e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
            }}
          >
            {label}
            {facts && (key === 'holdings' || key === 'watchlist') ? ` ${facts[key].length}` : ''}
          </button>
        ))}
      </div>
      <div ref={tabBody}>
        <ReadStatus loading={loading} hasData={facts !== undefined} label="正在加载投资记录…" />
        {common && tab === 'holdings' && (
          <HoldingsTable
            {...common}
            mandates={mandates}
            relationError={relationError}
            relationLoading={relationLoading}
            visit={visit}
            toolbar={listHeader('持仓明细', common.facts.holdings.length, '只')}
          />
        )}
        {common && ['watchlist', 'trades', 'history'].includes(tab) && (
          <div className={panel.panel}>
            {tab === 'watchlist' && listHeader('自选列表', common.facts.watchlist.length, '只')}
            {tab === 'trades' && listHeader('操作记录', common.facts.trades.length, '条')}
            {tab === 'history' && (
              <div className={css.tableBar}>
                <div className={css.tableTitle}>
                  <h2>修订历史</h2>
                  <span>{common.facts.corrections.length + common.facts.revisions.length} 条</span>
                </div>
              </div>
            )}
            {tab === 'watchlist' && <WatchlistTable {...common} />}
            {tab === 'trades' && <TradesTable {...common} />}
            {tab === 'history' && <RevisionHistory {...common} />}
          </div>
        )}
        {facts && tab === 'risk' && <RiskPreference facts={facts} />}
        {tab === 'personal' && (
          <PersonalizationPage
            refreshKey={viewRefresh}
            hasSecurities={!!facts && facts.holdings.length + facts.watchlist.length > 0}
          />
        )}
        {facts && tab === 'protection' && (
          <PositionRiskPlans
            facts={facts}
            visit={visit}
            openRisk={() => {
              select('risk')
              requestAnimationFrame(() =>
                tabList.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(),
              )
            }}
            refreshKey={viewRefresh}
          />
        )}
      </div>
      {edit && (
        <InvestmentEditor
          target={edit}
          close={() => setEdit(undefined)}
          saved={() => {
            setEdit(undefined)
            const place =
              edit?.kind === 'watchlist' || edit?.kind === 'remove'
                ? '自选'
                : edit?.kind === 'trade'
                  ? '操作记录'
                  : '修订历史'
            setNotice(`已保存，可在「${place}」回查。`)
          }}
        />
      )}
    </main>
  )
}
