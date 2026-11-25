export type Actions = {
  chooseWorkspace: (path: string) => Promise<void>
  mountComposer: (root: HTMLElement) => () => void
  start: () => void
  openHistory: (id: string) => void
  select: (id: string | null) => void
  reconnect: () => void
}
