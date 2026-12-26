import type { Edit } from './model.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import menuCss from './InventoryMenu.module.css'

export function InventoryMore({
  item,
  open,
  edit,
  menuId,
  setMenuId,
}: {
  item: StrategyInventoryItem
  open: (id: string) => void
  edit: (value: Edit) => void
  menuId?: string
  setMenuId: (id?: string) => void
}) {
  return (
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
          <button onClick={() => edit({ action: 'retire', strategy: item.strategy })}>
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
  )
}
