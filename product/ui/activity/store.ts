import { request } from '../shared/api.js'
import { readFailure, type ReadFailure } from '../shared/read-failure.js'
import { useSyncExternalStore } from 'react'
import {
  rememberActivity,
  unseenActivity,
  type ActivityRecord,
  type SeenActivity,
} from './model.js'
const key = 'huohuo.activity-seen.v1'
const listeners = new Set<() => void>()
let snapshot = {
  items: [] as ActivityRecord[],
  count: 0,
  loaded: false,
  loading: true,
  refreshing: false,
  error: '',
  failure: undefined as ReadFailure | undefined,
}
let seen: SeenActivity = {}
let pending: Promise<void> | undefined
let timer: ReturnType<typeof setInterval> | undefined
function readSeen() {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      seen = Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string'))
    }
  } catch {}
  return seen
}
function emit() {
  snapshot = { ...snapshot, count: unseenActivity(snapshot.items, seen) }
  for (const listener of listeners) listener()
}
export function refreshActivity(manual = false): Promise<void> {
  if (document.hidden) return Promise.resolve()
  if (pending) {
    if (manual) {
      snapshot = { ...snapshot, refreshing: true }
      emit()
    }
    return pending
  }
  snapshot = { ...snapshot, loading: !snapshot.loaded, refreshing: manual }
  emit()
  pending = request<{ items: ActivityRecord[] }>('notifications')
    .then((data) => {
      if (!Array.isArray(data.items)) throw new SyntaxError('提醒记录格式暂不可用。')
      snapshot = { ...snapshot, items: data.items, loaded: true, error: '', failure: undefined }
    })
    .catch((error) => {
      const failure = readFailure(error)
      snapshot = {
        ...snapshot,
        error: failure.title,
        failure,
        ...(failure.kind === 'access' ? { items: [], loaded: false } : {}),
      }
    })
    .finally(() => {
      pending = undefined
      snapshot = { ...snapshot, loading: false, refreshing: false }
      emit()
    })
  return pending
}
export function markActivitySeen(visible: readonly ActivityRecord[]) {
  const next = rememberActivity(readSeen(), visible)
  if (JSON.stringify(next) === JSON.stringify(seen)) return
  seen = next
  try {
    localStorage.setItem(key, JSON.stringify(seen))
  } catch {}
  emit()
}
function storage(event: StorageEvent) {
  if (event.key === key) {
    readSeen()
    emit()
  }
}
function focus() {
  void refreshActivity()
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    readSeen()
    emit()
    void refreshActivity()
    timer = setInterval(focus, 30000)
    window.addEventListener('focus', focus)
    window.addEventListener('storage', storage)
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      clearInterval(timer)
      window.removeEventListener('focus', focus)
      window.removeEventListener('storage', storage)
    }
  }
}
export function useActivity() {
  return useSyncExternalStore(subscribe, () => snapshot)
}
