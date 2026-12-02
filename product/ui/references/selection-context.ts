import {
  buildSelectionReference,
  parseSelectionMentions,
  selectionMention,
  type SelectionQuoteInput,
  type SelectionReference,
} from '../../selection-reference.js'

export const selectionSourceName = '摘录'
export const selectionAskEventName = 'huohuo-ask-selection'
export const selectionAskReadyEventName = 'huohuo-ask-selection-ready'
export const selectionPreviewEventName = 'huohuo-selection-preview'
export const selectionAskChannelName = 'huohuo-selection-ask'
export const pendingSelectionStorageKey = 'huohuo-pending-selection-ask'
const pendingSelectionTtlMs = 60_000

const mentions = new Map<string, string>()
const listeners = new Set<() => void>()

export function primeSelectionReferences(text: string) {
  let changed = false
  for (const row of parseSelectionMentions(text)) {
    const key = row.mention.slice(1)
    if (!mentions.has(key)) {
      mentions.set(key, row.label)
      changed = true
    }
  }
  if (changed) for (const notify of listeners) notify()
}

export const selectionLexicon = () => [...mentions.keys()]

export function listenSelectionLexicon(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function buildSelectionMention(input: SelectionQuoteInput): string | null {
  const ref = buildSelectionReference(input)
  if (!ref) return null
  const mention = selectionMention(ref)
  primeSelectionReferences(mention)
  return mention
}

export function askSelection(input: SelectionQuoteInput): boolean {
  const mention = buildSelectionMention(input)
  if (!mention) return false
  window.dispatchEvent(new CustomEvent(selectionAskEventName, { detail: { mention } }))
  return true
}

export function notifySelectionDraftReady(): void {
  window.dispatchEvent(new CustomEvent(selectionAskReadyEventName))
}

export function previewSelection(target: SelectionReference): void {
  window.dispatchEvent(new CustomEvent(selectionPreviewEventName, { detail: target }))
}

export function consumePendingSelectionAsk(): SelectionQuoteInput | null {
  try {
    const raw = localStorage.getItem(pendingSelectionStorageKey)
    if (!raw) return null
    localStorage.removeItem(pendingSelectionStorageKey)
    const parsed = JSON.parse(raw) as {
      createdAt?: unknown
      source?: unknown
      text?: unknown
      pageTitle?: unknown
      context?: unknown
    }
    if (
      typeof parsed?.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > pendingSelectionTtlMs ||
      typeof parsed.text !== 'string'
    ) {
      return null
    }
    return {
      source:
        typeof parsed.source === 'string'
          ? (parsed.source as SelectionQuoteInput['source'])
          : 'evidence',
      text: parsed.text,
      pageTitle: typeof parsed.pageTitle === 'string' ? parsed.pageTitle : undefined,
      context:
        parsed.context && typeof parsed.context === 'object'
          ? (parsed.context as SelectionQuoteInput['context'])
          : undefined,
    }
  } catch {
    return null
  }
}
