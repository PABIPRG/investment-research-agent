import { selectionQuoteMaxLength, type SelectionReference } from '../../selection-reference.js'
import {
  askSelection,
  selectionAskReadyEventName,
  selectionPreviewEventName,
} from '../references/selection-context.js'
import { extractSelectionContext } from './context-extract.js'
import {
  computePopoverPosition,
  extractSelection,
  resolveSelectionSource,
  type SelectionSnapshot,
} from './detect.js'
import { copyPlainText, openSelectionPreview } from './preview.js'
import { viewportChange, visibleViewport } from '../shared/visibleViewport.js'
import css from './SelectionPopover.module.css'

function supportsManualPopover(element: HTMLElement): boolean {
  return typeof element.showPopover === 'function' && typeof element.hidePopover === 'function'
}

export function mountSelectionPopover(): () => void {
  const bar = document.createElement('div')
  bar.className = css.bar
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', '选中文本操作')
  bar.setAttribute('data-huohuo-selection-bar', '')
  const usePopover = supportsManualPopover(bar)
  if (usePopover) {
    bar.setAttribute('popover', 'manual')
  } else {
    bar.hidden = true
  }

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = css.action
  copyBtn.dataset.huohuoSelectionAction = 'copy'
  copyBtn.textContent = '复制'

  const divider = document.createElement('span')
  divider.className = css.divider
  divider.setAttribute('aria-hidden', 'true')

  const askBtn = document.createElement('button')
  askBtn.type = 'button'
  askBtn.className = `${css.action} ${css.primary}`
  askBtn.dataset.huohuoSelectionAction = 'ask'
  askBtn.textContent = '问火火'

  bar.append(copyBtn, divider, askBtn)
  document.body.append(bar)

  const pendingBadge = document.createElement('p')
  pendingBadge.className = css.pending
  pendingBadge.setAttribute('role', 'status')
  pendingBadge.setAttribute('data-huohuo-selection-pending', '')
  pendingBadge.setAttribute('data-huohuo-selection-ignore', '')
  pendingBadge.textContent = '正在打开火火新对话…'
  const usePendingPopover = supportsManualPopover(pendingBadge)
  if (usePendingPopover) pendingBadge.setAttribute('popover', 'manual')
  else pendingBadge.hidden = true
  document.body.append(pendingBadge)

  let current: SelectionSnapshot | null = null
  let open = false
  let pendingOpen = false
  let pointerSelecting = false
  let rafId = 0
  let copyTimer = 0
  let pendingShowTimer = 0
  let pendingFailSafeTimer = 0

  const hidePending = () => {
    if (pendingShowTimer) {
      window.clearTimeout(pendingShowTimer)
      pendingShowTimer = 0
    }
    if (pendingFailSafeTimer) {
      window.clearTimeout(pendingFailSafeTimer)
      pendingFailSafeTimer = 0
    }
    if (!pendingOpen) return
    pendingOpen = false
    if (usePendingPopover) {
      try {
        pendingBadge.hidePopover()
      } catch {
        /* Ignore already closed popover. */
      }
    } else {
      delete pendingBadge.dataset.fallbackOpen
      pendingBadge.hidden = true
    }
  }

  const schedulePending = () => {
    hidePending()
    pendingShowTimer = window.setTimeout(() => {
      pendingShowTimer = 0
      pendingOpen = true
      if (usePendingPopover) {
        try {
          pendingBadge.showPopover()
        } catch {
          pendingBadge.dataset.fallbackOpen = 'true'
        }
      } else {
        pendingBadge.hidden = false
        pendingBadge.dataset.fallbackOpen = 'true'
      }
    }, 120)
    pendingFailSafeTimer = window.setTimeout(hidePending, 20000)
  }

  const clearTimers = () => {
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (copyTimer) {
      window.clearTimeout(copyTimer)
      copyTimer = 0
    }
  }

  const hide = () => {
    clearTimers()
    current = null
    copyBtn.textContent = '复制'
    if (!open) return
    open = false
    if (usePopover) {
      try {
        bar.hidePopover()
      } catch {
        /* Ignore already closed popover. */
      }
    } else {
      delete bar.dataset.fallbackOpen
      bar.hidden = true
    }
  }

  const show = (snapshot: SelectionSnapshot) => {
    current = snapshot
    copyBtn.textContent = '复制'
    const truncated = [...snapshot.text].length > selectionQuoteMaxLength
    askBtn.title = truncated
      ? `新开对话询问火火（超过 ${selectionQuoteMaxLength} 字将截取前 ${selectionQuoteMaxLength} 字）`
      : '带着选中内容新开对话询问火火'
    if (usePopover) {
      if (!open) {
        try {
          bar.showPopover()
        } catch {
          bar.dataset.fallbackOpen = 'true'
        }
      }
    } else {
      bar.hidden = false
      bar.dataset.fallbackOpen = 'true'
    }
    open = true
    const size = bar.getBoundingClientRect()
    const pos = computePopoverPosition(
      snapshot.rect,
      { width: size.width || 156, height: size.height || 40 },
      visibleViewport(),
    )
    bar.style.left = `${Math.round(pos.left)}px`
    bar.style.top = `${Math.round(pos.top)}px`
    bar.dataset.placement = pos.placement
  }

  const scheduleSync = () => {
    if (rafId) cancelAnimationFrame(rafId)
    rafId = requestAnimationFrame(() => {
      rafId = 0
      if (pointerSelecting) return
      const snapshot = extractSelection(window.getSelection())
      if (!snapshot) {
        hide()
        return
      }
      show(snapshot)
    })
  }

  const preventSelectionLoss = (event: Event) => {
    event.preventDefault()
  }
  bar.addEventListener('pointerdown', preventSelectionLoss)
  bar.addEventListener('mousedown', preventSelectionLoss)

  copyBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const text = current?.text || window.getSelection()?.toString().trim() || ''
    if (!text) {
      hide()
      return
    }
    void copyPlainText(text).then((ok) => {
      copyBtn.textContent = ok ? '已复制' : '复制失败'
      if (copyTimer) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => hide(), 1100)
    })
  })

  askBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const snapshot = current ?? extractSelection(window.getSelection())
    if (!snapshot) {
      hide()
      return
    }
    const { source, pageTitle } = resolveSelectionSource(
      snapshot.anchorNode,
      document.documentElement.dataset.huohuoPanel ?? null,
    )
    const context = extractSelectionContext(snapshot.anchorNode, snapshot.text)
    hide()
    window.getSelection()?.removeAllRanges()
    schedulePending()
    if (!askSelection({ source, text: snapshot.text, pageTitle, context })) hidePending()
  })

  const onPointerDown = (event: PointerEvent) => {
    if (bar.contains(event.target as Node)) return
    pointerSelecting = true
    if (open) hide()
  }
  const onPointerUp = (event: PointerEvent) => {
    if (bar.contains(event.target as Node)) return
    pointerSelecting = false
    scheduleSync()
  }
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      if (open) hide()
      return
    }
    if (
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.key === 'a' ||
      event.key === 'A'
    ) {
      scheduleSync()
    }
  }
  const onSelectionChange = () => {
    if (pointerSelecting) return
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) {
      if (open) hide()
    }
  }
  const onViewportChange = () => {
    if (open) hide()
  }
  const onPreview = (event: Event) => {
    const target = (event as CustomEvent<SelectionReference>).detail
    if (target?.text) openSelectionPreview(target)
  }

  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('pointerup', onPointerUp, true)
  document.addEventListener('keyup', onKeyUp, true)
  document.addEventListener('selectionchange', onSelectionChange)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener(viewportChange, onViewportChange)
  window.addEventListener(selectionPreviewEventName, onPreview)
  window.addEventListener(selectionAskReadyEventName, hidePending)

  return () => {
    hide()
    hidePending()
    bar.removeEventListener('pointerdown', preventSelectionLoss)
    bar.removeEventListener('mousedown', preventSelectionLoss)
    document.removeEventListener('pointerdown', onPointerDown, true)
    document.removeEventListener('pointerup', onPointerUp, true)
    document.removeEventListener('keyup', onKeyUp, true)
    document.removeEventListener('selectionchange', onSelectionChange)
    window.removeEventListener('scroll', onViewportChange, true)
    window.removeEventListener(viewportChange, onViewportChange)
    window.removeEventListener(selectionPreviewEventName, onPreview)
    window.removeEventListener(selectionAskReadyEventName, hidePending)
    bar.remove()
    pendingBadge.remove()
  }
}
