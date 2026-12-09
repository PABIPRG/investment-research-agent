import { useState } from 'react'
import { serializeEntityContext } from '../selection/context-extract.js'
import page from '../shared/Page.module.css'
import panel from '../shared/Panel.module.css'
import css from '../Business.module.css'
import { TableCols, tableMinWidth, type ColKind } from '../shared/TableCols.js'
import { TableScroll } from '../shared/TableScroll.js'
import {
  filterStrategyInventory,
  strategyInventory,
  strategyWorkflowLabels,
  type StrategyInventoryItem,
  type StrategyWorkflowBand,
} from './strategy-progress.js'
import { pct, ruleLabels, verification, type Edit, type StrategyView } from './model.js'
import { StrategyIdentityCell } from './StrategyIdentityCell.js'
import local from './StrategyInventory.module.css'

const strategyCols: ColKind[] = ['wide', 'metric', 'medium', 'metric', 'actionsWide']
const bandOrder: StrategyWorkflowBand[] = ['attention', 'ready', 'waiting', 'failed']
const bandHelp: Record<StrategyWorkflowBand, string> = {
  attention: '待回测、待确认进化动作或已有衍生候选。',
  ready: '已经满足最低影子日期，正在等待下一次进化判定。',
  waiting: '仍在积累有效影子日期，不生成进化动作。',
  failed: '样本外未达标、未采用或已经停止验证。',
}

function StrategyTable({
  items,
  open,
  edit,
  view,
}: {
  items: StrategyInventoryItem[]
  open: (id: string) => void
  edit: (value: Edit) => void
  view: StrategyView
}) {
  return (
    <TableScroll className={local.tableScroll} stickyFirst stickyActions>
      <table
        className={`${css.table} ${local.table}`}
        style={{ minWidth: tableMinWidth(strategyCols) }}
      >
        <TableCols cols={strategyCols} />
        <thead>
          <tr>
            {['策略 / 证券', '自进化进度', '当前状态', '影子收益 / 回撤', '下一步'].map((label) => (
              <th key={label}>{label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const strategy = item.strategy
            return (
              <tr
                key={strategy.id}
                data-huohuo-context={serializeEntityContext({
                  kind: 'strategy',
                  id: strategy.id,
                  name: strategy.name,
                  revision: strategy.revision,
                  status: strategy.status,
                  securities: strategy.securities.map(
                    (security) => `${security.code} ${security.name}`,
                  ),
                })}
              >
                <td>
                  <StrategyIdentityCell
                    strategy={strategy}
                    archive={view.legacy_archive?.[strategy.id]}
                  />
                  {strategy.asset_pool && (
                    <small>动态资产池 · 前 {strategy.asset_pool.top_n} 只</small>
                  )}
                </td>
                <td>
                  <strong>
                    {item.progress.validShadowDays} / {item.progress.minimumShadowDays} 日
                  </strong>
                  <small>
                    {ruleLabels[strategy.kind]} · 版本 {strategy.revision}
                  </small>
                </td>
                <td>
                  <strong className={local.workflowState}>{item.statusText}</strong>
                  <small>
                    {verification[strategy.verification_status]}
                    {item.actionCount ? ` · ${item.actionCount} 项待处理` : ''}
                  </small>
                </td>
                <td>
                  <strong>{pct(item.returnPct)}</strong>
                  <small>回撤 {pct(item.maxDrawdownPct)}</small>
                </td>
                <td>
                  {item.actionCount > 0 && (
                    <button onClick={() => open(strategy.id)}>处理 {item.actionCount} 项</button>
                  )}
                  {strategy.status === 'candidate' && (
                    <button onClick={() => edit({ action: 'backtest', strategy })}>运行回测</button>
                  )}
                  <button onClick={() => open(strategy.id)}>查看记录</button>
                  <button
                    data-variant="danger"
                    onClick={() => edit({ action: 'delete', strategy })}
                  >
                    删除
                  </button>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </TableScroll>
  )
}

function StrategyGroup({
  band,
  items,
  open,
  edit,
  view,
  expanded,
}: {
  band: StrategyWorkflowBand
  items: StrategyInventoryItem[]
  open: (id: string) => void
  edit: (value: Edit) => void
  view: StrategyView
  expanded: boolean
}) {
  if (!items.length) return null
  const heading = (
    <>
      <span>
        <strong>{strategyWorkflowLabels[band]}</strong>
        <small>{bandHelp[band]}</small>
      </span>
      <b>{items.length}</b>
    </>
  )
  const table = <StrategyTable items={items} open={open} edit={edit} view={view} />
  if (band === 'failed') {
    return (
      <details className={local.strategyGroup} data-band={band} open={expanded || undefined}>
        <summary>{heading}</summary>
        <p>这些策略保留历史记录，但不再出现在默认关注区。展开后可查看失败原因或重新核对。</p>
        {table}
      </details>
    )
  }
  return (
    <section className={local.strategyGroup} data-band={band}>
      <header>{heading}</header>
      {table}
    </section>
  )
}

export function StrategyInventory({
  view,
  open,
  edit,
}: {
  view: StrategyView
  open: (id: string) => void
  edit: (value: Edit) => void
}) {
  const [band, setBand] = useState<StrategyWorkflowBand | 'all'>('all')
  const [query, setQuery] = useState('')
  const allItems = strategyInventory(view)
  const visible = filterStrategyInventory(allItems, band, query)
  const filters: { value: StrategyWorkflowBand | 'all'; label: string }[] = [
    { value: 'all', label: '全部' },
    ...bandOrder.map((value) => ({ value, label: strategyWorkflowLabels[value] })),
  ]

  return (
    <section className={`${panel.panel} ${local.inventory}`} aria-label="策略列表">
      <div className={local.inventoryHead}>
        <div>
          <h2>策略列表</h2>
          <p>按当前需要处理的事项分组；失败和停止项保留在列表底部。</p>
        </div>
        <label className={local.search}>
          <span>搜索策略或证券</span>
          <input
            type="search"
            value={query}
            placeholder="输入名称或代码"
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      <div className={page.chips} role="group" aria-label="按策略状态筛选">
        {filters.map((filter) => (
          <button
            key={filter.value}
            aria-pressed={band === filter.value}
            onClick={() => setBand(filter.value)}
          >
            {filter.label}（{filterStrategyInventory(allItems, filter.value, '').length}）
          </button>
        ))}
      </div>
      {visible.length ? (
        <div className={local.strategyGroups}>
          {bandOrder.map((value) => (
            <StrategyGroup
              key={value}
              band={value}
              items={visible.filter((item) => item.band === value)}
              open={open}
              edit={edit}
              view={view}
              expanded={band === 'failed'}
            />
          ))}
        </div>
      ) : (
        <div className={local.noResults}>
          <strong>没有符合条件的策略</strong>
          <p>清除搜索词或切换到“全部”继续查看。</p>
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
