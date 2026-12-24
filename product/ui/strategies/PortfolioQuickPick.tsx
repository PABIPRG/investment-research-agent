import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useInvestment } from '../investment/useInvestment.js'
import type { SearchResult } from '../investment/search-model.js'
import type { Security } from '../investment/types.js'
import { errorText, request } from '../shared/api.js'
import { SearchInput } from '../shared/SearchInput.js'
import {
  filterQuickItems,
  isNonStockItem,
  resolveQuickCandidate,
  toQuickItems,
  type PortfolioQuickItem,
  type BasketScope,
} from './portfolio-quick-pick.js'
import css from './MultiSecurityPicker.module.css'

export function PortfolioQuickPick({
  selected,
  maximum,
  disabled,
  scope,
  onAdd,
  onRemove,
}: {
  selected: readonly Security[]
  maximum: number
  disabled: boolean
  scope: BasketScope
  onAdd: (security: Security) => void
  onRemove: (code: string) => void
}) {
  const { facts, loading, error, refresh } = useInvestment()
  const holdings = toQuickItems((facts?.holdings ?? []).filter((row) => row.quantity > 0))
  const watchlist = toQuickItems(facts?.watchlist ?? [])
  const tabsId = useId()
  const [source, setSource] = useState<'holdings' | 'watchlist'>('holdings')
  const options = [
    { value: 'holdings', label: facts ? `我的持仓 (${holdings.length})` : '我的持仓' },
    { value: 'watchlist', label: facts ? `我的自选 (${watchlist.length})` : '我的自选' },
  ] as const
  const [userPickedSource, setUserPickedSource] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [pendingCode, setPendingCode] = useState<string>()
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (userPickedSource || !facts) return
    if (holdings.length === 0 && watchlist.length > 0) setSource('watchlist')
  }, [facts, holdings.length, watchlist.length, userPickedSource])

  const stocksOnly = scope !== '固定篮子'
  const pending = useRef<AbortController>()
  useLayoutEffect(() => {
    setPendingCode(undefined)
    setNotice('')
    return () => pending.current?.abort()
  }, [scope, selected])

  const selectedCodes = new Set(selected.map((item) => item.code))
  const atLimit = selected.length >= maximum
  const items = source === 'holdings' ? holdings : watchlist
  const visibleItems = filterQuickItems(items, keyword)

  const toggle = async (item: PortfolioQuickItem) => {
    setNotice('')
    if (selectedCodes.has(item.ticker)) {
      onRemove(item.ticker)
      return
    }
    if (atLimit || pendingCode) return
    if (stocksOnly && isNonStockItem(item)) {
      setNotice(`${item.label}（${item.ticker}）不能加入${scope}，请选择沪深 A 股。`)
      return
    }
    const task = new AbortController()
    pending.current = task
    setPendingCode(item.ticker)
    try {
      const result = await request<SearchResult>(
        'security-search',
        { query: item.ticker },
        task.signal,
      )
      if (task.signal.aborted) return
      const resolved = resolveQuickCandidate(item, result, scope)
      if (resolved.security) onAdd(resolved.security)
      else if (resolved.error) setNotice(resolved.error)
    } catch (e) {
      if (!task.signal.aborted) setNotice(errorText(e))
    } finally {
      if (!task.signal.aborted) setPendingCode(undefined)
    }
  }

  return (
    <div className={css.quickBox} aria-label="从持仓或自选快捷选择">
      <div className={css.quickHead}>
        <span className={css.quickTitle}>快捷选择</span>
        <SegmentedControl<typeof source>
          id={tabsId}
          label="持仓或自选来源"
          value={source}
          disabled={disabled}
          options={options}
          onChange={(next) => {
            setUserPickedSource(true)
            setSource(next)
            setKeyword('')
            setNotice('')
          }}
        />
      </div>
      {options.map(({ value }) => (
        <div
          key={value}
          role="tabpanel"
          id={`${tabsId}-${value}-panel`}
          aria-labelledby={`${tabsId}-${value}`}
          hidden={source !== value}
        >
          {source === value && (
            <div className={css.quickPanel}>
              {items.length > 0 && (
                <SearchInput
                  compact
                  value={keyword}
                  disabled={disabled}
                  aria-label={source === 'holdings' ? '筛选我的持仓' : '筛选我的自选'}
                  placeholder={`筛选 ${items.length} 只${source === 'holdings' ? '持仓' : '自选'}（名称或代码）`}
                  onChange={(e) => setKeyword(e.target.value)}
                />
              )}
              {loading && !facts ? (
                <p className={css.quickEmpty} role="status">
                  正在读取持仓与自选…
                </p>
              ) : error && !facts ? (
                <p className={css.quickStatus} role="status">
                  <span>持仓与自选暂时无法读取，可直接使用下方搜索。</span>
                  <button
                    type="button"
                    className={css.quickRetry}
                    onClick={refresh}
                    disabled={disabled}
                  >
                    重试
                  </button>
                </p>
              ) : items.length === 0 ? (
                <p className={css.quickEmpty}>
                  {source === 'holdings'
                    ? '暂无已录入持仓，可切换自选或在下方搜索添加。'
                    : '暂无已录入自选，可切换持仓或在下方搜索添加。'}
                </p>
              ) : visibleItems.length === 0 ? (
                <p className={css.quickEmpty}>
                  当前{source === 'holdings' ? '持仓' : '自选'}中未匹配到「{keyword.trim()}
                  」，可在下方搜索全市场证券。
                </p>
              ) : (
                <div
                  className={css.quickList}
                  role="group"
                  aria-label={source === 'holdings' ? '持仓证券' : '自选证券'}
                >
                  {visibleItems.map((item) => {
                    const picked = selectedCodes.has(item.ticker)
                    const blocked = stocksOnly && !picked && isNonStockItem(item)
                    const busyItem = pendingCode === item.ticker
                    return (
                      <button
                        key={item.ticker}
                        type="button"
                        className={css.quickChip}
                        aria-pressed={picked}
                        disabled={
                          disabled ||
                          Boolean(pendingCode && !busyItem) ||
                          (!picked && (atLimit || blocked))
                        }
                        title={
                          blocked
                            ? scope + '仅支持沪深 A 股'
                            : picked
                              ? `点击移除 ${item.label}`
                              : `加入 ${item.label}（${item.ticker}）`
                        }
                        onClick={() => void toggle(item)}
                      >
                        {picked && (
                          <span className={css.quickCheck} aria-hidden="true">
                            ✓
                          </span>
                        )}
                        <strong>{item.label}</strong>
                        <span>{busyItem ? '核验中…' : item.ticker}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      ))}
      {notice && (
        <p className={css.quickNotice} role="status">
          {notice}
        </p>
      )}
    </div>
  )
}
