import { useLayoutEffect, type RefObject } from 'react'
import { viewportChange, visibleViewport } from './visibleViewport.js'

/** Keep nested controls in their owning dialog, above scroll clips and sticky actions. */
export function useAnchoredPanel(
  trigger: RefObject<HTMLElement>,
  id: string,
  open: boolean,
  kind: 'picker' | 'select' | 'hint',
  align: 'start' | 'center' | 'end' = 'start',
  placement: 'top' | 'bottom' = 'bottom',
) {
  useLayoutEffect(() => {
    if (!open) return
    const button = trigger.current
    const panel = document.getElementById(id)
    if (!button || !panel) return
    if (typeof panel.showPopover === 'function') {
      panel.setAttribute('popover', 'manual')
      panel.showPopover()
    }
    const place = (event?: Event) => {
      if (event?.target instanceof Node && panel.contains(event.target)) return
      const rect = button.getBoundingClientRect()
      const viewport = visibleViewport()
      const left = viewport.left + 8
      const top = viewport.top + 8
      const right = viewport.right - 8
      const bottom = viewport.bottom - 8
      const width = right - left
      const height = bottom - top
      if (width <= 0 || height <= 0) return
      const style = panel.style
      style.maxWidth = width + 'px'
      if (kind === 'select') style.width = Math.min(rect.width, width) + 'px'
      const above = rect.top - top - 6,
        below = bottom - rect.bottom - 6
      const needed = Math.min(panel.scrollHeight, kind === 'select' ? 260 : height)
      const up =
        placement === 'top' ? above >= needed || above > below : below < needed && above > below
      // Give a long list independent scrolling. A calendar may need to straddle
      // its trigger when neither side is tall enough, especially in landscape.
      const room = up ? above : below
      const limit = kind === 'select' && room >= 96 ? Math.min(room, 260) : height
      style.maxHeight = Math.min(height, limit) + 'px'
      const x =
        align === 'center'
          ? rect.left + (rect.width - panel.offsetWidth) / 2
          : align === 'end'
            ? rect.right - panel.offsetWidth
            : rect.left
      const y = up ? rect.top - 6 - panel.offsetHeight : rect.bottom + 6
      style.left = Math.max(left, Math.min(x, right - panel.offsetWidth)) + 'px'
      style.top = Math.max(top, Math.min(y, bottom - panel.offsetHeight)) + 'px'
      panel.dataset.placement = up ? 'top' : 'bottom'
    }
    place()
    const observer = new ResizeObserver(() => place())
    observer.observe(button)
    observer.observe(panel)
    window.addEventListener('scroll', place, true)
    window.addEventListener(viewportChange, place)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener(viewportChange, place)
      if (panel.matches('[popover]')) {
        if (panel.matches(':popover-open')) panel.hidePopover()
        panel.removeAttribute('popover')
      }
    }
  }, [trigger, id, open, kind, align, placement])
}
