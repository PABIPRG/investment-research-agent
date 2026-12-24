import { ReturnValue } from './ReturnValue.js'
import { viewportChange } from '../shared/visibleViewport.js'
import { StatusTag } from '../shared/StatusTag.js'
import { StrategyRoute } from './StrategyRoute.js'
import routeStyles from './StrategyRoute.module.css'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { StrategyIdentityCell, StrategySecuritiesCell } from './StrategyIdentityCell.js'
import { SearchInput } from '../shared/SearchInput.js'
import { inventoryIdMatch, searchStrategyInventory } from './strategy-search.js'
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
import { strategyStopFact } from './strategy-records.js'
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
  const [menuId, setMenuId] = useState<string>()
  const root = useRef<HTMLElement>(null)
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
    window.addEventListener(viewportChange, position)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('scroll', position, true)
      window.removeEventListener(viewportChange, position)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [menuId])
  const inventory = useMemo(() => strategyInventory(view), [view])
  const { items, focus } = useMemo(
    () => searchStrategyInventory(inventory, query),
    [inventory, query],
  )
  const visible = sortStrategyInventory(filterStrategyInventory(items, band))
  const otherBands = (['pending', 'rejected', 'unknown'] as const).filter(
    (value) => value === band || items.some((item) => item.band === value),
  )
  const pending = items.filter((item) => item.actionCount > 0)
  return (
    <section ref={root} className={`${panel.panel} ${local.inventory}`} aria-label="我的策略">
      <div className={local.inventoryHead} data-inventory-toolbar aria-label="策略列表工具">
        <h2 aria-live="polite">{focus ? '策略家族' : '我的策略'}</h2>
        {pending.length === 1 ? (
          <button
            className={local.pendingBtn}
            data-pending-shortcut
            aria-label={`${pending[0].strategy.name} · 查看调整`}
            onClick={() => open(pending[0].strategy.id, 'evolution')}
          >
            查看调整建议 →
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
                {pending.length} 条策略有调整建议 ▾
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
        <SearchInput
          className={local.search}
          aria-label="搜索策略或证券"
          aria-description="输入完整策略 ID 可查看整个策略家族"
          value={query}
          placeholder="策略 ID、名称或证券代码"
          onChange={(e) => {
            const next = e.target.value
            setQuery(next)
            if (inventoryIdMatch(inventory, next)) setBand('all')
          }}
        />
      </div>
      <div className={local.filterArea} data-route-region>
        <StrategyRoute
          selected={band}
          totalCount={items.length}
          counts={{
            candidate: items.filter((i) => i.band === 'candidate').length,
            tracking: items.filter((i) => i.band === 'tracking').length,
            stopped: items.filter((i) => i.band === 'stopped').length,
          }}
          onSelect={setBand}
          onReset={() => setBand('all')}
        />
        {otherBands.length > 0 && (
          <div className={local.otherFilters} role="group" aria-label="其他策略状态">
            {otherBands.map((value) => (
              <button key={value} aria-pressed={band === value} onClick={() => setBand(value)}>
                {strategyWorkflowLabels[value]}（{filterStrategyInventory(items, value).length}）
              </button>
            ))}
          </div>
        )}
      </div>
      {visible.length ? (
        <table className={`${css.table} ${local.table}`}>
          <thead>
            <tr>
              {['策略名称', '策略类型', '证券', '当前状态', '模拟收益', '最大回撤', '操作'].map(
                (label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {visible.map((item) => {
              const stopFact = item.band === 'stopped' ? strategyStopFact(item.strategy) : undefined
              return (
                <tr
                  key={item.strategy.id}
                  data-pending-row={item.actionCount > 0 || undefined}
                  data-menu-only={item.nextAction === 'records' || undefined}
                  data-empty-metrics={
                    item.returnPct == null && item.maxDrawdownPct == null ? 'true' : undefined
                  }
                  data-huohuo-context={serializeEntityContext({
                    kind: 'strategy',
                    id: item.strategy.id,
                    name: item.strategy.name,
                    revision: item.strategy.revision,
                    status: item.strategy.status,
                    securities: item.strategy.securities.map((s) => `${s.code} ${s.name}`),
                  })}
                >
                  <td data-label="策略名称">
                    <StrategyIdentityCell
                      strategy={item.strategy}
                      archive={view.legacy_archive?.[item.strategy.id]}
                      open={() => open(item.strategy.id)}
                      titleClassName={local.name}
                    />
                    {focus === item && <small data-huohuo-selection-ignore>匹配此 ID</small>}
                  </td>
                  <td data-label="策略类型">{item.strategyType}</td>
                  <StrategySecuritiesCell strategy={item.strategy} />
                  <td data-label="当前状态">
                    <div className={local.stateLine}>
                      <strong className={local.state} data-state={item.band}>
                        <span
                          className={routeStyles.dot}
                          data-state={item.band}
                          aria-hidden="true"
                        />
                        {item.stateLabel}
                      </strong>
                      {item.riskWarning && <StatusTag tone="warn">风险警示</StatusTag>}
                      {item.band === 'stopped' && stopFact && (
                        <StatusTag tone="active">
                          {stopFact === 'eliminated' ? '评估淘汰' : '手动'}
                        </StatusTag>
                      )}
                    </div>
                    <small
                      className={local.stateNote}
                      data-outdated={(item.outdated && !item.runningAction) || undefined}
                    >
                      {item.statusText}
                    </small>
                  </td>
                  <td data-label="模拟收益" data-tone={item.returnPct == null ? 'empty' : 'value'}>
                    <ReturnValue value={item.returnPct} />
                  </td>
                  <td
                    data-label="最大回撤"
                    data-tone={item.maxDrawdownPct == null ? 'empty' : 'value'}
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
                              {item.band === 'candidate' ? '停止验证' : '停止跟踪'}
                            </button>
                          )}
                          <div className={menuCss.menuDivider} role="separator" />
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
              )
            })}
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
