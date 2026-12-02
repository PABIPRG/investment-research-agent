import {
  sanitizeContextMetadata,
  sanitizeEntityContext,
  type SelectionContextMetadata,
  type SelectionEntityContext,
} from '../../selection-reference.js'

const actionColumnHeaders = new Set(['操作', '下一步', '管理'])
const surroundingLimit = 500

export function serializeEntityContext(entity: SelectionEntityContext): string | undefined {
  const clean = sanitizeEntityContext(entity)
  return clean ? JSON.stringify(clean) : undefined
}

function elementOf(node: Node | null): Element | null {
  if (!node) return null
  return node.nodeType === 1 ? (node as Element) : node.parentElement
}

function cleanElementText(element: Element, ignoreButtons = true): string {
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim()
      if (text) parts.push(text)
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return
    if (
      el.hasAttribute('data-huohuo-selection-bar') ||
      el.hasAttribute('data-huohuo-selection-ignore')
    ) {
      return
    }
    if (ignoreButtons && ['BUTTON', 'SCRIPT', 'STYLE'].includes(el.tagName)) return
    for (const child of el.childNodes) walk(child)
  }
  walk(element)
  return parts.join(' ').replace(/\s+/g, ' ').trim()
}

function extractEntityFromAncestors(element: Element): SelectionEntityContext | undefined {
  const merged: Record<string, unknown> = {}
  const nodes: Element[] = []
  let cursor: Element | null = element
  while (cursor) {
    if (cursor.hasAttribute('data-huohuo-context')) nodes.push(cursor)
    cursor = cursor.parentElement
  }
  // Outer first, inner overrides more specific fields.
  for (const node of nodes.reverse()) {
    try {
      const raw = JSON.parse(node.getAttribute('data-huohuo-context') || '')
      const clean = sanitizeEntityContext(raw)
      if (clean) Object.assign(merged, clean)
    } catch {
      /* Ignore malformed DOM context markers. */
    }
  }
  return sanitizeEntityContext(merged)
}

function extractTableContext(
  element: Element,
): { column?: string; row?: Record<string, string> } | undefined {
  const cell = element.closest('td, th')
  const tr = cell?.closest('tr')
  const table = tr?.closest('table')
  if (!cell || !tr || !table) return undefined

  const headerCells = [...table.querySelectorAll('thead tr:last-child th')]
  const headers = headerCells.map((th) => cleanElementText(th, false))
  const rowCells = [...tr.children].filter(
    (child) => child.tagName === 'TD' || child.tagName === 'TH',
  )
  const cellIndex = rowCells.indexOf(cell)
  const column = cellIndex >= 0 && headers[cellIndex] ? headers[cellIndex] : undefined

  const row: Record<string, string> = {}
  rowCells.forEach((td, idx) => {
    const header = headers[idx] || `列${idx + 1}`
    if (actionColumnHeaders.has(header)) return
    const value = cleanElementText(td, true)
    if (value) row[header] = value
  })
  if (!column && !Object.keys(row).length) return undefined
  return { column, row: Object.keys(row).length ? row : undefined }
}

function extractSectionTitle(element: Element): string | undefined {
  const container = element.closest(
    'dialog, [role="dialog"], article, [role="listitem"], [role="region"], section, details',
  )
  if (!container) return undefined
  const heading = container
    .querySelector('h1, h2, h3, summary')
    ?.textContent?.replace(/\s+/g, ' ')
    .trim()
  if (heading && heading !== '与火火的对话') return heading
  const aria = container.getAttribute('aria-label')?.replace(/\s+/g, ' ').trim()
  return aria && aria !== '与火火的对话' ? aria : undefined
}

export function trimSurroundingWindow(
  fullText: string,
  selectedText: string,
  maxChars = surroundingLimit,
): string | undefined {
  const normalizedFull = fullText.replace(/\s+/g, ' ').trim()
  const normalizedSelected = selectedText.replace(/\s+/g, ' ').trim()
  if (!normalizedFull || !normalizedSelected) return undefined
  // Skip surrounding if selection already covers almost the entire container.
  if (
    normalizedFull === normalizedSelected ||
    normalizedSelected.length >= normalizedFull.length * 0.85
  ) {
    return undefined
  }
  const fullChars = [...normalizedFull]
  if (fullChars.length <= maxChars) return normalizedFull
  const pos = normalizedFull.indexOf(normalizedSelected)
  if (pos < 0) return fullChars.slice(0, maxChars).join('') + '…'
  const prefixChars = [...normalizedFull.slice(0, pos)].length
  const selectedChars = [...normalizedSelected].length
  const budget = Math.max(0, maxChars - selectedChars)
  const before = Math.floor(budget / 2)
  const start = Math.max(0, prefixChars - before)
  const end = Math.min(fullChars.length, start + maxChars)
  const adjustedStart = Math.max(0, end - maxChars)
  const slice = fullChars.slice(adjustedStart, end).join('')
  return `${adjustedStart > 0 ? '…' : ''}${slice}${end < fullChars.length ? '…' : ''}`
}

function extractSurrounding(element: Element, selectedText: string): string | undefined {
  const block = element.closest(
    '[data-chat-node-key], article, [role="listitem"], blockquote, li, dd, p, section',
  )
  if (!block) return undefined
  return trimSurroundingWindow(cleanElementText(block, true), selectedText)
}

export function extractSelectionContext(
  node: Node | null,
  selectedText: string,
): SelectionContextMetadata | undefined {
  const element = elementOf(node)
  if (!element) return undefined
  const entity = extractEntityFromAncestors(element)
  const table = extractTableContext(element)
  const section = extractSectionTitle(element)
  const surrounding = table?.row ? undefined : extractSurrounding(element, selectedText)
  return sanitizeContextMetadata({
    section,
    column: table?.column,
    row: table?.row,
    surrounding,
    entity,
  })
}
