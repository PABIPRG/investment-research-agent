export type NavigationPosition = 'top' | 'left'
export const navigationPositionKey = 'huohuo.navigation-position'
type StoragePort = Pick<Storage, 'getItem' | 'setItem'>

/** One browser preference owner shared by Settings and the product shell. */
export function createNavigationPreference(storage: StoragePort) {
  const read = (): NavigationPosition => {
    try {
      return storage.getItem(navigationPositionKey) === 'top' ? 'top' : 'left'
    } catch {
      return 'left'
    }
  }
  let snapshot = { position: read(), saved: true }
  const listeners = new Set<() => void>()
  const publish = (position: NavigationPosition, saved: boolean) => {
    if (snapshot.position === position && snapshot.saved === saved) return
    snapshot = { position, saved }
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (position: NavigationPosition) => {
      let saved = true
      try {
        storage.setItem(navigationPositionKey, position)
      } catch {
        saved = false
      }
      publish(position, saved)
    },
    reload: () => publish(read(), true),
  }
}

export function navigationMode(position: NavigationPosition, narrow: boolean, collapsed: boolean) {
  return narrow || position === 'top' ? 'top' : collapsed ? 'collapsed' : 'wide'
}
