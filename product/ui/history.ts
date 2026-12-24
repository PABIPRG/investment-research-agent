import type { ConversationProjection } from './activity/conversation-types.js'
import type { DshUiContext } from './dsh-face.js'
import { text } from './i18n/runtime.js'
export interface ChatSummary {
  id: string
  title?: string
  parentId?: string
  origin?: 'subagent'
  running: boolean
  blank: boolean
  updatedAt: number
  retainedBy?: { mainView?: number }
  projectionValues?: { agentPreset?: string | null }
}
export interface ChatList {
  ids: string[]
  byId: Record<string, ChatSummary>
  phase: 'pending' | 'ready'
  projectionsBySession?: Record<string, ConversationProjection>
}

export type RenameIssue = 'history.invalidTitle' | 'history.renameDenied' | 'history.renameFailed'

/** Match DSH's workspace action. A temporary reference also covers unopened sessions.
 * Only DSH's accepted title projection updates the list and conversation header. */
export async function renameHistorySession(
  sessions: Pick<DshUiContext['sessions'], 'using'>,
  id: string,
  draft: string,
): Promise<RenameIssue | null> {
  const title = draft.trim()
  if (!title) return 'history.invalidTitle'
  try {
    const result = await sessions.using(id, { source: 'workspaceOperation' }, ({ binding }) =>
      binding.session.rename(title),
    )
    if (result.ok) return null
    if (result.error.code === 'session/title-invalid') return 'history.invalidTitle'
    if (result.error.code === 'remote-access/denied') return 'history.renameDenied'
    return 'history.renameFailed'
  } catch {
    return 'history.renameFailed'
  }
}

/** Navigation is a projection of DSH-owned data, never a second conversation store. */
export function historyRows(
  list: ChatList,
  archived: readonly string[],
  selected?: string,
  archiveReady = true,
  agentPreset = 'huohuo',
) {
  if (list.phase !== 'ready' || !archiveReady) return []
  const excluded = new Set(archived)
  return list.ids
    .map((id) => list.byId[id])
    .filter(
      (row): row is ChatSummary =>
        !!row &&
        row.projectionValues?.agentPreset === agentPreset &&
        row.origin !== 'subagent' &&
        !excluded.has(row.id) &&
        (!row.blank || row.id === selected),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .map((row) => ({
      ...row,
      label: row.title?.trim() || text(row.blank ? 'chat.new' : 'history.untitled'),
    }))
}
