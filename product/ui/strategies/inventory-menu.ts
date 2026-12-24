import { visibleViewport } from '../shared/visibleViewport.js'

export function positionPopover(menu: HTMLElement, panel: HTMLElement, trigger: Element) {
  const viewport = visibleViewport()
  const triggerBox = trigger.getBoundingClientRect()
  let above = triggerBox.top - viewport.top,
    below = viewport.bottom - triggerBox.bottom,
    left = viewport.left,
    right = viewport.right
  for (let parent = menu.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent),
      bounds = parent.getBoundingClientRect()
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY)) {
      above = Math.min(above, triggerBox.top - bounds.top)
      below = Math.min(below, bounds.bottom - triggerBox.bottom)
    }
    if (/(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      left = Math.max(left, bounds.x + parent.clientLeft)
      right = Math.min(right, bounds.x + parent.clientLeft + parent.clientWidth)
    }
  }
  const up = below < panel.scrollHeight + 8 && above > below
  menu.dataset.openUp = String(up)
  panel.style.setProperty('--menu-space', `${Math.max(48, (up ? above : below) - 8)}px`)
  panel.style.setProperty('--menu-shift', '0px')
  const box = panel.getBoundingClientRect()
  const shift = Math.max(left + 4 - box.left, Math.min(0, right - 4 - box.right))
  panel.style.setProperty('--menu-shift', `${shift}px`)
}

export function positionMenu(root: HTMLElement | null) {
  const menu = root?.querySelector<HTMLElement>('details[data-inventory-menu][open]')
  const panel = menu?.querySelector<HTMLElement>('[data-menu-panel]')
  const summary = menu?.querySelector('summary')
  if (!menu || !panel || !summary) return
  positionPopover(menu, panel, summary)
}
