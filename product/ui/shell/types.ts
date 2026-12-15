import type { HomeEntry } from './home-entry.js'
export type Actions = {
  preview: import('../dsh/EvidencePane.js').EvidencePreview
  homeEntry: HomeEntry
  home: (sessionId?: string) => Promise<void>
  agentPreset: string
  chooseWorkspace: (path: string) => Promise<void>
  mountComposer: (root: HTMLElement) => () => void
  start: () => Promise<void>
  openHistory: (id: string) => void
  select: (id: string | null) => void
  reconnect: () => void
}
