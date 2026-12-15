import type { SelectionSourceKey } from '../../selection-reference.js'

export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface SelectionSnapshot {
  text: string
  rect: SelectionRect
  anchorNode: Node
}

const ignoredSelector = [
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[data-huohuo-selection-bar]',
  '[data-huohuo-selection-ignore]',
].join(',')

const panelSourceMap: Record<string, SelectionSourceKey> = {
  chat: 'chat',
  'huohuo-research': 'mandates',
  'huohuo-activity': 'activity',
  'huohuo-investment': 'investment',
  'huohuo-evolution': 'evolution',
  'huohuo-notifications': 'notifications',
}

function elementOf(node: Node | null): Element | null {
  if (!node) return null
  return node.nodeType === 1 ? (node as Element) : node.parentElement
}

export function isIgnoredSelectionNode(node: Node | null): boolean {
  const element = elementOf(node)
  if (!element) return true
  if (element.closest(ignoredSelector)) return true
  const editable = element as HTMLElement
  return Boolean(editable.isContentEditable)
}

export function extractSelection(selection: Selection | null): SelectionSnapshot | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (
    isIgnoredSelectionNode(selection.anchorNode) ||
    isIgnoredSelectionNode(selection.focusNode) ||
    isIgnoredSelectionNode(range.commonAncestorContainer)
  ) {
    return null
  }
  const text = selection.toString().trim()
  if (!text) return null
  const rects = [...range.getClientRects()].filter((r) => r.width > 0 || r.height > 0)
  const raw = rects.length ? range.getBoundingClientRect() : null
  if (!raw || (raw.width === 0 && raw.height === 0)) return null
  return {
    text,
    rect: {
      left: raw.left,
      top: raw.top,
      right: raw.right,
      bottom: raw.bottom,
      width: raw.width,
      height: raw.height,
    },
    anchorNode: range.commonAncestorContainer,
  }
}

export function resolveSelectionSource(
  node: Node | null,
  activePanel?: string | null,
): { source: SelectionSourceKey; pageTitle?: string } {
  const element = elementOf(node)
  if (element?.closest('[role="dialog"]')) {
    const dialog = element.closest<HTMLElement>('[role="dialog"]')
    const heading = dialog?.querySelector('h1, h2')?.textContent?.trim()
    if (
      heading?.includes('设置') ||
      dialog?.getAttribute('aria-label')?.includes('设置') ||
      dialog?.querySelector('[data-settings-section], [aria-label*="设置"]')
    ) {
      return { source: 'settings', pageTitle: heading || undefined }
    }
    if (heading)
      return { source: panelSourceMap[activePanel || 'chat'] ?? 'page', pageTitle: heading }
  }
  if (element?.closest('[data-huohuo-conversation]')) {
    return { source: 'chat' }
  }
  const source = panelSourceMap[activePanel || 'chat'] ?? 'page'
  const heading = element
    ?.closest('section, main, article')
    ?.querySelector('h1, h2')
    ?.textContent?.trim()
  return {
    source,
    pageTitle: heading && heading !== '与火火的对话' ? heading : undefined,
  }
}

export function computePopoverPosition(
  rect: SelectionRect,
  bar: { width: number; height: number },
  viewport: { width: number; height: number; left?: number; top?: number },
  margin = 12,
  gap = 10,
): { left: number; top: number; placement: 'top' | 'bottom' } {
  const centerX = rect.left + rect.width / 2 - bar.width / 2
  const { left: x = 0, top: y = 0 } = viewport
  const left = Math.max(x + margin, Math.min(centerX, x + viewport.width - bar.width - margin))
  const maxTop = Math.max(y + margin, y + viewport.height - bar.height - margin)
  const above = rect.top - bar.height - gap
  if (above >= y + margin) {
    return { left, top: Math.min(above, maxTop), placement: 'top' }
  }
  const below = rect.bottom + gap
  return {
    left,
    top: Math.max(y + margin, Math.min(below, maxTop)),
    placement: 'bottom',
  }
}
