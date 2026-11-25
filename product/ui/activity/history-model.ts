import type { Change } from './dashboard-model.js'
import type { ConversationRow } from './conversation-model.js'
export type HistoryFilter = 'all' | 'research' | 'reminder' | 'conversation'
export type HistoryEntry =
  | { id: string; kind: 'change'; at?: number; row: Change }
  | { id: string; kind: 'conversation'; at?: number; row: ConversationRow }
/** Keep formal record identities and unknown times; only combine their display order. */
export function historyEntries(
  changes: readonly Change[],
  conversations: readonly ConversationRow[],
  filter: HistoryFilter,
): HistoryEntry[] {
  const entries: HistoryEntry[] = [
    ...changes
      .filter((row) => filter === 'all' || row.kind === filter)
      .map((row) => ({ id: `change:${row.id}`, kind: 'change' as const, at: row.at, row })),
    ...(filter === 'all' || filter === 'conversation'
      ? conversations.map((row) => ({
          id: `conversation:${row.id}`,
          kind: 'conversation' as const,
          at: row.updatedAt === undefined ? undefined : row.updatedAt / 1000,
          row,
        }))
      : []),
  ]
  const saved = (at?: number) => (at && Number.isFinite(at) && at > 0 ? at : 0)
  return entries.sort((a, b) => saved(b.at) - saved(a.at) || a.id.localeCompare(b.id))
}
export function historyPage<T>(entries: readonly T[], requested: number) {
  const pages = Math.max(1, Math.ceil(entries.length / 5))
  const page = Math.min(pages - 1, Math.max(0, Math.floor(requested) || 0))
  return { rows: entries.slice(page * 5, page * 5 + 5), page, pages, total: entries.length }
}
export function historyReceipts(entries: readonly HistoryEntry[]) {
  return entries.flatMap((entry) => (entry.kind === 'change' ? entry.row.records : []))
}
