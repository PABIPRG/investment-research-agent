import { useSyncExternalStore } from 'react'
import { localeRevision, subscribeLocale, text } from './runtime.js'

export function useText() {
  useSyncExternalStore(subscribeLocale, localeRevision)
  return text
}
