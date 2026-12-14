import { StrategyRoute } from './StrategyRoute.js'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { StrategyIdentityCell } from './StrategyIdentityCell.js'
import { SearchInput } from '../shared/SearchInput.js'
import { serializeEntityContext } from '../selection/context-extract.js'
import panel from '../shared/Panel.module.css'
import css from '../Business.module.css'
import {
  filterStrategyInventory,
  sortStrategyInventory,
  strategyInventory,
  strategyWorkflowLabels,
  type StrategyWorkflowBand,
} from './strategy-progress.js'
import { positionMenu } from './inventory-menu.js'
import { pct, type Edit, type StrategyView } from './model.js'
import menuCss from './InventoryMenu.module.css'
import local from './StrategyInventory.module.css'
export function StrategyInventory({
  view,
  open,
  edit,
}: {
  view: StrategyView
  open: (id: string, tab?: 'overview' | 'evolution') => void
  edit: (value: Edit) => void
}) {
  const [band, setBand] = useState<StrategyWorkflowBand | 'all'>('all')
  const [query, setQuery] = useState('')
  const [showRoute, setShowRoute] = useState(true)
  const [menuId, setMenuId] = useState<string>()
  const root = useRef<HTMLElement>(null)
  const routeId = useId()
  useLayoutEffect(() => {
    if (!menuId) return
    const outside = (event: PointerEvent) => {
      const menu = root.current?.querySelector('details[data-inventory-menu][open]')
      if (!menu?.contains(event.target as Node)) setMenuId(undefined)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      root.current
        ?.querySelector<HTMLElement>('details[data-inventory-menu][open] summary')
        ?.focus()
      setMenuId(undefined)
    }
    const position = () => positionMenu(root.current)
    position()
    document.addEventListener('scroll', position, true)
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [menuId])
  const items = strategyInventory(view)
  const visible = sortStrategyInventory(filterStrategyInventory(items, band, query))
  const otherBands = (['rejected', 'unknown'] as const).filter((value) =>
    items.some((item) => item.band === value),
  )
  const pending = items.filter((item) => item.actionCount > 0)
  const filterButton = (value: StrategyWorkflowBand) => (
    <button key={value} aria-pressed={band === value} onClick={() => setBand(value)}>
      {strategyWorkflowLabels[value]}（{filterStrategyInventory(items, value, '').length}）
    </button>
  )
  return (
    <section ref={root} className={`${panel.panel} ${local.inventory}`} aria-label="我的策略">
      <div className={local.inventoryHead}>
        <h2>我的策略</h2>
        <SearchInput
          className={local.search}
          aria-label="搜索策略或证券"
          value={query}
          placeholder="搜索名称或证券代码"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className={local.toolbar} data-inventory-toolbar aria-label="策略列表工具">
        <button data-reset-filter aria-pressed={band === 'all'} onClick={() => setBand('all')}>
          全部（{items.length}）
        </button>
        <div className={local.pendingArea}>
          {pending.length === 1 ? (
            <button
              data-pending-shortcut
              aria-label={`${pending[0].strategy.name} · 查看调整`}
              onClick={() => open(pending[0].strategy.id, 'evolution')}
            >
              待确认（1）
            </button>
          ) : (
            pending.length > 1 && (
              <details
                className={`${menuCss.menu} ${menuCss.pendingMenu}`}
                data-inventory-menu
                open={menuId === 'pending'}
              >
                <summary
                  data-pending-shortcut
                  onClick={(event) => {
                    event.preventDefault()
                    setMenuId(menuId === 'pending' ? undefined : 'pending')
                  }}
                >
                  待确认（{pending.length}）
                </summary>
                <div data-menu-panel onClickCapture={() => setMenuId(undefined)}>
                  {pending.map((item) => (
                    <button
                      key={item.strategy.id}
                      onClick={() => open(item.strategy.id, 'evolution')}
                    >
                      {item.strategy.name}
                    </button>
                  ))}
                </div>
              </details>
            )
          )}
        </div>
        <button
          className={local.routeToggle}
          aria-expanded={showRoute}
          aria-controls={routeId}
          onClick={() => setShowRoute(!showRoute)}
        >
          {showRoute ? '收起路线' : '展开路线'}
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
            <path
              d={showRoute ? 'm4 10 4-4 4 4' : 'm4 6 4 4 4-4'}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
      <div id={routeId} className={local.filterArea} data-route-region>
        {showRoute ? (
          <StrategyRoute
            selected={band}
            counts={{
              candidate: items.filter((i) => i.band === 'candidate').length,
              tracking: items.filter((i) => i.band === 'tracking').length,
              watch: items.filter((i) => i.band === 'watch').length,
              stopped: items.filter((i) => i.band === 'stopped').length,
            }}
            onSelect={setBand}
          />
        ) : (
          <div className={local.compactFilters} role="group" aria-label="按策略状态筛选">
            {(['candidate', 'tracking', 'watch', 'stopped'] as const).map(filterButton)}
          </div>
        )}
        {otherBands.length > 0 && (
          <div className={local.otherFilters} role="group" aria-label="其他策略状态">
            {otherBands.map(filterButton)}
          </div>
        )}
      </div>
      {visible.length ? (
        <table className={`${css.table} ${local.table}`}>
          <thead>
            <tr>
              {['策略 / 证券', '当前状态', '模拟收益', '最大回撤', '操作'].map((label) => (
                <th key={label}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => (
              <tr
                key={item.strategy.id}
                data-huohuo-context={serializeEntityContext({
                  kind: 'strategy',
                  id: item.strategy.id,
                  name: item.strategy.name,
                  revision: item.strategy.revision,
                  status: item.strategy.status,
                  securities: item.strategy.securities.map((s) => `${s.code} ${s.name}`),
                })}
              >
                <td data-label="策略 / 证券">
                  <StrategyIdentityCell
                    strategy={item.strategy}
                    archive={view.legacy_archive?.[item.strategy.id]}
                    open={() => open(item.strategy.id)}
                    titleClassName={local.name}
                  />
                </td>
                <td data-label="当前状态">
                  <strong className={local.state} data-state={item.band}>
                    {item.stateLabel}
                  </strong>
                  <small>{item.statusText}</small>
                </td>
                <td
                  data-label="模拟收益"
                  data-tone={
                    item.returnPct == null
                      ? 'empty'
                      : item.returnPct > 0
                        ? 'positive'
                        : item.returnPct < 0
                          ? 'negative'
                          : 'neutral'
                  }
                >
                  {pct(item.returnPct, true)}
                </td>
                <td
                  data-label="最大回撤"
                  data-tone={item.maxDrawdownPct == null ? 'empty' : undefined}
                >
                  {pct(item.maxDrawdownPct)}
                </td>
                <td data-label="操作">
                  <div className={local.rowActions}>
                    {item.nextAction !== 'records' && (
                      <button
                        onClick={() =>
                          item.nextAction === 'proposal'
                            ? open(item.strategy.id, 'evolution')
                            : edit({ action: item.nextAction, strategy: item.strategy })
                        }
                      >
                        {item.nextLabel}
                      </button>
                    )}
                    <details
                      className={`${menuCss.menu} ${menuCss.more}`}
                      data-strategy-more
                      data-inventory-menu
                      open={menuId === item.strategy.id}
                    >
                      <summary
                        aria-label={`${item.strategy.name}的更多操作`}
                        onClick={(event) => {
                          event.preventDefault()
                          setMenuId(menuId === item.strategy.id ? undefined : item.strategy.id)
                        }}
                      >
                        <span aria-hidden="true">•••</span>
                      </summary>
                      <div data-menu-panel onClickCapture={() => setMenuId(undefined)}>
                        <button onClick={() => open(item.strategy.id)}>查看详情</button>
                        {!['stopped', 'rejected'].includes(item.band) && (
                          <button
                            onClick={() => edit({ action: 'retire', strategy: item.strategy })}
                          >
                            停止验证
                          </button>
                        )}
                        <button
                          data-variant="danger"
                          onClick={() => edit({ action: 'delete', strategy: item.strategy })}
                        >
                          删除策略
                        </button>
                      </div>
                    </details>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className={local.noResults}>
          <strong>没有符合条件的策略</strong>
          <button
            onClick={() => {
              setQuery('')
              setBand('all')
            }}
          >
            清除筛选
          </button>
        </div>
      )}
    </section>
  )
}
