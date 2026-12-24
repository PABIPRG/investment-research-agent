import { viewportChange } from '../shared/visibleViewport.js'
import { useId, useLayoutEffect, useRef } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { StatusTag } from '../shared/StatusTag.js'
import { actionLabels, type Edit, type Strategy } from './model.js'
import { positionPopover } from './inventory-menu.js'
import type { StrategyInventoryItem } from './strategy-progress.js'
import menuCss from './InventoryMenu.module.css'
import local from './StrategyDetails.module.css'
import familyCss from './StrategyFamilyTree.module.css'

export function StrategyDetailHeader({
  strategy: s,
  workflow,
  openFamily,
  moreOpen,
  setMoreOpen,
  edit,
}: {
  strategy: Strategy
  workflow: StrategyInventoryItem
  openFamily?: () => void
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
    workflow.band === 'unknown' ? 'warn' : workflow.band === 'tracking' ? 'active' : 'muted'
  return (
    <div className={local.heroTop}>
      <div className={local.heroMeta}>
        <span className={local.targets}>
          {s.universe
            ? `${s.universe.canonical_name} · 纳入 ${s.universe.member_count} 只 · ${s.universe.as_of}`
            : s.securities.map((x) => `${x.name} (${x.code})`).join('、')}
        </span>
        <StatusTag tone={tone}>{workflow.stateLabel}</StatusTag>
        {workflow.riskWarning && <StatusTag tone="warn">风险警示</StatusTag>}
        {openFamily && (
          <button type="button" className={familyCss.open} onClick={openFamily}>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="6" y="1" width="4" height="4" rx="1" />
              <path d="M8 5v3M3 11V8h10v3" />
              <rect x="1" y="11" width="4" height="4" rx="1" />
              <rect x="11" y="11" width="4" height="4" rx="1" />
            </svg>
            策略家族树
          </button>
        )}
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
                (action === 'evolve' && !!workflow.managedSources) ||
                (action === 'backtest' && !!s.universe && !s.universe.historical_backtest) ||
                (action === 'shadow' && !!s.universe && !s.universe.future_shadow) ||
                (action !== 'backtest' &&
                  (workflow.waitingForSource ||
                    (workflow.band !== 'tracking' &&
                      !(
                        action === 'shadow' &&
                        (workflow.simulation === 'confirm' || s.universe?.future_shadow)
                      ))))
              }
              onClick={() => edit({ action, strategy: s })}
            >
              {action === 'shadow' && workflow.simulation === 'confirm'
                ? '确认模拟起点'
                : actionLabels[action]}
            </button>
          ))}
          {(!s.universe || s.universe.future_shadow) && (
            <button onClick={() => edit({ action: 'signal_policy', strategy: s })}>跟踪设置</button>
          )}
          <div className={menuCss.menuDivider} role="separator" />
          {!['stopped', 'rejected'].includes(workflow.band) && (
            <button onClick={() => edit({ action: 'retire', strategy: s })}>
              {workflow.band === 'candidate' ? '停止验证' : '停止跟踪'}
            </button>
          )}
          <button data-variant="danger" onClick={() => edit({ action: 'delete', strategy: s })}>
            删除策略
          </button>
        </div>
      </div>
    </div>
  )
}
