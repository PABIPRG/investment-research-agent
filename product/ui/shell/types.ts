export type Actions = {
  agentPreset: string
  chooseWorkspace: (path: string) => Promise<void>
  mountComposer: (root: HTMLElement) => () => void
  start: () => void
  openHistory: (id: string) => void
  select: (id: string | null) => void
  reconnect: () => void
}
