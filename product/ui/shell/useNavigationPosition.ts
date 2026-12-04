import { useSyncExternalStore } from 'react'
import { createNavigationPreference, navigationPositionKey } from './navigation-preference.js'

const preference = createNavigationPreference({
  getItem: (key) => localStorage.getItem(key),
  setItem: (key, value) => localStorage.setItem(key, value),
})
const subscribe = (listener: () => void) => {
  const stop = preference.subscribe(listener)
  const sync = (event: StorageEvent) => {
    if (event.key === navigationPositionKey || event.key === null) preference.reload()
  }
  window.addEventListener('storage', sync)
  return () => {
    stop()
    window.removeEventListener('storage', sync)
  }
}

export function useNavigationPosition() {
  const state = useSyncExternalStore(subscribe, preference.getSnapshot)
  return { ...state, set: preference.set }
}
