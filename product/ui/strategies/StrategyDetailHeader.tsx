import { viewportChange } from '../shared/visibleViewport.js'
import { useId, useLayoutEffect, useRef } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { StatusTag } from '../shared/StatusTag.js'
import { actionLabels, type Edit, type Strategy } from './model.js'
import { positionPopover } from './inventory-menu.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import menuCss from './InventoryMenu.module.css'
import local from './StrategyDetails.module.css'

export function StrategyDetailHeader({
  strategy: s,
  workflow,
  moreOpen,
  setMoreOpen,
  edit,
}: {
  strategy: Strategy
  workflow: StrategyInventoryItem
  moreOpen: boolean
  setMoreOpen: (open: boolean) => void
  edit: (e: Edit) => void
}) {
  const moreId = useId()
  const menuRef = useRef<HTMLDivElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!moreOpen) return
    const ownDialog = menuRef.current?.closest('dialog')
    const isTopDialog = () => {
      const openDialogs = document.querySelectorAll('dialog[open]')
      return !ownDialog || openDialogs[openDialogs.length - 1] === ownDialog
    }
    const position = () => {
      if (menuRef.current && panelRef.current && toggleRef.current)
        positionPopover(menuRef.current, panelRef.current, toggleRef.current)
    }
    position()
    if (isTopDialog() && !panelRef.current?.contains(document.activeElement)) {
      panelRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({
        preventScroll: true,
      })
    }
    const outside = (event: PointerEvent) => {
      if (!isTopDialog()) return
      if (!menuRef.current?.contains(event.target as Node)) setMoreOpen(false)
    }
    const closePopover = (event: Event) => {
      if (!isTopDialog()) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setMoreOpen(false)
      toggleRef.current?.focus({ preventScroll: true })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closePopover(event)
    }
    document.addEventListener('scroll', position, true)
    window.addEventListener(viewportChange, position)
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', onKeyDown, true)
    ownDialog?.addEventListener('cancel', closePopover, true)
    return () => {
      document.removeEventListener('scroll', position, true)
      window.removeEventListener(viewportChange, position)
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', onKeyDown, true)
      ownDialog?.removeEventListener('cancel', closePopover, true)
    }
  }, [moreOpen, setMoreOpen])
  const tone =
    workflow.actionCount > 0 || workflow.band === 'watch' || workflow.band === 'unknown'
      ? 'warn'
      : workflow.band === 'tracking'
        ? 'active'
        : 'muted'
  return (
    <div className={local.heroTop}>
      <div className={local.heroMeta}>
        <span className={local.targets}>
          {s.securities.map((x) => `${x.name} (${x.code})`).join('、')}
        </span>
        <StatusTag tone={tone}>
          {workflow.stateLabel}
          {workflow.actionCount > 0 ? ' · 待确认' : ''}
        </StatusTag>
      </div>
      <div ref={menuRef} className={`${menuCss.menu} ${local.moreWrap}`}>
        <button
          ref={toggleRef}
          className={local.moreToggle}
          aria-expanded={moreOpen}
          aria-controls={moreId}
          onClick={() => setMoreOpen(!moreOpen)}
        >
          更多操作
          <IconChevronDownOutlineRegular size={16} className={local.chevron} />
        </button>
        <div
          ref={panelRef}
          id={moreId}
          hidden={!moreOpen}
          className={local.morePopover}
          data-menu-panel
        >
          {(['backtest', 'shadow', 'evolve'] as const).map((action) => (
            <button
              key={action}
              disabled={
                !!workflow.runningAction ||
                (action !== 'backtest' && !['tracking', 'watch'].includes(workflow.band))
              }
              onClick={() => edit({ action, strategy: s })}
            >
              {actionLabels[action]}
            </button>
          ))}
          <button onClick={() => edit({ action: 'signal_policy', strategy: s })}>跟踪设置</button>
          <div className={menuCss.menuDivider} role="separator" />
          {!['stopped', 'rejected'].includes(workflow.band) && (
            <button onClick={() => edit({ action: 'retire', strategy: s })}>停止验证</button>
          )}
          <button data-variant="danger" onClick={() => edit({ action: 'delete', strategy: s })}>
            删除策略
          </button>
        </div>
      </div>
    </div>
  )
}
