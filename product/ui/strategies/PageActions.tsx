import { viewportChange } from '../shared/visibleViewport.js'
import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import { positionMenu } from './inventory-menu.js'
import menuCss from './InventoryMenu.module.css'
import css from '../Business.module.css'
import local from './Strategy.module.css'

export function PageActions({
  hasStrategies,
  active,
  loading,
  refreshing,
  onCreate,
  onEvolvePool,
  onPlugins,
  onRefresh,
}: {
  hasStrategies: boolean
  active: number
  loading: boolean
  refreshing: boolean
  onCreate: () => void
  onEvolvePool: () => void
  onPlugins: () => void
  onRefresh: () => void
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!menuOpen) return
    const outside = (event: PointerEvent) => {
      const menu = root.current?.querySelector('details[data-inventory-menu][open]')
      if (!menu?.contains(event.target as Node)) setMenuOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      root.current
        ?.querySelector<HTMLElement>('details[data-inventory-menu][open] summary')
        ?.focus()
      setMenuOpen(false)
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
  }, [menuOpen])
  return (
    <div ref={root} className={`${css.tools} ${local.pageActions}`} data-strategy-page-actions>
      {hasStrategies && (
        <Button variant="primary" className={local.primaryAction} onClick={onCreate}>
          新增策略
        </Button>
      )}
      {active > 0 && (
        <Button
          variant="outline"
          className={local.desktopOnly}
          disabled={loading}
          onClick={onEvolvePool}
        >
          生成全池预案
        </Button>
      )}
      <Button
        variant="outline"
        className={hasStrategies ? local.desktopOnly : local.primaryAction}
        onClick={onPlugins}
      >
        策略包
      </Button>
      <Button
        variant="outline"
        className={local.desktopOnly}
        disabled={loading || refreshing}
        onClick={onRefresh}
      >
        刷新记录
      </Button>
      <details
        className={`${menuCss.menu} ${menuCss.more} ${local.mobileMenu}`}
        data-inventory-menu
        open={menuOpen}
      >
        <summary
          aria-label="更多页面操作"
          onClick={(event) => {
            event.preventDefault()
            setMenuOpen((prev) => !prev)
          }}
        >
          <span aria-hidden="true">•••</span>
        </summary>
        <div data-menu-panel onClickCapture={() => setMenuOpen(false)}>
          {active > 0 && (
            <button disabled={!active || loading} onClick={onEvolvePool}>
              生成全池预案
            </button>
          )}
          {hasStrategies && <button onClick={onPlugins}>策略包</button>}
          <button disabled={loading || refreshing} onClick={onRefresh}>
            刷新记录
          </button>
        </div>
      </details>
    </div>
  )
}
