/** Only the initial ordinary entry selects home. DSH still owns every Session. */
export class HomeEntry {
  private state: 'waiting' | 'opening' | 'ready' | 'error'
  private listeners = new Set<() => void>()
  constructor(requested: boolean) {
    this.state = requested ? 'waiting' : 'ready'
  }
  getSnapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private set(state: typeof this.state) {
    if (this.state === state) return
    this.state = state
    for (const listener of this.listeners) listener()
  }
  cancel = () => this.set('ready')
  fail = () => {
    if (this.state === 'opening') this.set('error')
  }
  retry = () => {
    if (this.state === 'error') this.set('waiting')
  }
  advance(input: {
    ready: boolean
    hasWorkspace: boolean
    sessionId?: string
    openState?: string
    blank: boolean
  }) {
    if (this.state === 'ready' || this.state === 'error' || !input.ready) return false
    if (!input.hasWorkspace || (input.blank && input.openState === 'open')) {
      this.set('ready')
      return false
    }
    // Let the host finish restoring before selecting home; never race its retain/create.
    if (
      this.state === 'opening' ||
      !input.sessionId ||
      !['open', 'error'].includes(input.openState ?? '')
    )
      return false
    this.set('opening')
    return true
  }
}
