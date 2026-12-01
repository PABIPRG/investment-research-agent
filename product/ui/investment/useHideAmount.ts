import { useEffect, useState } from 'react'

export const MASK = '••••'
const STORAGE_KEY = 'huohuo.hide-account'
const listeners = new Set<(value: boolean) => void>()

function readHidden(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export function setAmountHidden(next: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(next))
  } catch {}
  for (const listener of listeners) listener(next)
}

/** Shared privacy toggle synced across chat account card and investment views. */
export function useHideAmount(): [boolean, (next: boolean) => void] {
  const [hidden, setHidden] = useState(readHidden)
  useEffect(() => {
    const sync = (value: boolean) => setHidden(value)
    listeners.add(sync)
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setHidden(readHidden())
    }
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(sync)
      window.removeEventListener('storage', onStorage)
    }
  }, [])
  return [hidden, setAmountHidden]
}
