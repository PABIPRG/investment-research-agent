import { productFetch } from '../transport.js'
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { observeInteraction } from './interaction.js'
import { acknowledge, ingest, interactionMatches, type Feed, type ReminderState } from './model.js'
import { emphasisFor, newFocus, reminderHead } from './emphasis.js'
const listeners = new Set<() => void>()
let state: ReminderState = { scope: '', seen: [], pending: [] }
let owned = false,
  busy = false,
  timer: ReturnType<typeof setInterval> | undefined
let release: (() => void) | undefined,
  claiming = false,
  lastFeed: Feed | undefined
let resuming = true
let focusCandidate: string | undefined
let expiryTimer: ReturnType<typeof setTimeout> | undefined
let snapshot = { ...state, owned }
// Suppress only the closed card while a pre-answer feed can still be in flight.
// The server remains authoritative. A discarded reply can make a card answerable again.
let closed: { sessionId: string; callId: string; until: number }[] = []
let recheck: ReturnType<typeof setTimeout> | undefined
function interactionEnded(sessionId: string, callId?: string) {
  if (sessionId && callId) {
    closed.push({ sessionId, callId, until: Date.now() + 10000 })
    emit()
  }
  clearTimeout(recheck)
  recheck = setTimeout(() => window.dispatchEvent(new Event('huohuo-attention-changed')), 200)
}
const tab = Math.random().toString(36).slice(2)
const cacheKey = () => `huohuo.reminders.v1:${state.scope}`
function emit() {
  closed = closed.filter((row) => row.until > Date.now())
  const pending = state.pending.filter(
    (row) => !closed.some(({ sessionId, callId }) => interactionMatches(row, sessionId, callId)),
  )
  snapshot = { ...state, pending, owned }
  clearTimeout(expiryTimer)
  const now = Date.now() / 1000
  const cue = owned && emphasisFor(reminderHead(pending, now), now)
  if (cue && listeners.size)
    expiryTimer = setTimeout(emit, Math.min(2147483647, Math.ceil((cue.expires_at - now) * 1000)))
  for (const fn of listeners) fn()
}
function cached(scope: string): { seen: string[]; pending: string[] } {
  try {
    const value = JSON.parse(localStorage.getItem(`huohuo.reminders.v1:${scope}`) || '{}')
    const ids = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(-1000) : []
    return { seen: ids(value.seen), pending: ids(value.pending) }
  } catch {
    return { seen: [], pending: [] }
  }
}
function persist() {
  try {
    localStorage.setItem(
      cacheKey(),
      JSON.stringify({ seen: state.seen, pending: state.pending.map((r) => r.id) }),
    )
  } catch {}
}
function relinquish() {
  focusCandidate = undefined
  release?.()
  release = undefined
  owned = false
  emit()
}
async function claim() {
  if (claiming || owned || !state.pending.length || document.hidden) return
  const scope = state.scope
  if (navigator.locks) {
    claiming = true
    void navigator.locks
      .request(`huohuo-reminder:${scope}`, { ifAvailable: true }, async (lock) => {
        claiming = false
        if (!lock || state.scope !== scope || document.hidden || !state.pending.length) return
        owned = true
        emit()
        await new Promise<void>((resolve) => {
          release = resolve
        })
      })
      .catch(() => {
        claiming = false
      })
  } else {
    // Older browsers: short owner lease, confirmed before rendering. No business sends occur here.
    try {
      const key = cacheKey() + ':lease',
        now = Date.now()
      const previous = JSON.parse(localStorage.getItem(key) || '{}')
      if (previous.until > now && previous.tab !== tab) return
      localStorage.setItem(key, JSON.stringify({ tab, until: now + 7000 }))
      setTimeout(() => {
        const holder = JSON.parse(localStorage.getItem(key) || '{}')
        if (holder.tab !== tab || document.hidden || state.scope !== scope) return
        owned = true
        release = () => {
          if (JSON.parse(localStorage.getItem(key) || '{}').tab === tab)
            localStorage.removeItem(key)
        }
        emit()
      }, 100)
    } catch {
      owned = true
      emit()
    }
  }
}
export async function refreshReminders() {
  if (busy || document.hidden) return
  busy = true
  let synchronized = false
  try {
    const response = await productFetch('api/huohuo/app-notifications', {
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
    if (response.status === 403) {
      closed = []
      state = { scope: '', seen: [], pending: [] }
      lastFeed = undefined
      relinquish()
      return
    }
    if (!response.ok) return
    const feed: Feed = await response.json()
    if (!/^[a-f0-9]{32}$/.test(feed.scope) || !Array.isArray(feed.items)) return
    focusCandidate = newFocus(state, feed, resuming || document.hidden, Date.now() / 1000)
    if (state.scope !== feed.scope) {
      if (state.scope) closed = []
      relinquish()
      const saved = cached(feed.scope)
      state = {
        scope: feed.scope,
        seen: saved.seen.filter(
          (id) =>
            !saved.pending.includes(id) && !feed.items.some((r) => r.id === id && r.persistent),
        ),
        pending: [],
      }
      state = ingest(state, feed, true, saved.pending)
    } else state = ingest(state, feed)
    lastFeed = feed
    synchronized = true
    persist()
    emit()
    void claim()
  } catch {
    /* Keep a pending prompt on a temporary outage; never invent or resend one. */
  } finally {
    resuming = !synchronized || document.hidden
    if (resuming) focusCandidate = undefined
    busy = false
  }
}
export function respondReminder(id: string) {
  const row = state.pending.find((r) => r.id === id)
  if (row?.persistent && ['mandate', 'strategy', 'evolution'].includes(row.kind))
    void productFetch('api/huohuo/app-notification-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    }).catch(() => {})
  state = acknowledge(state, id)
  persist()
  emit()
  if (!state.pending.length) relinquish()
}
function sync(event: StorageEvent) {
  if (!lastFeed || event.key !== cacheKey()) return
  const saved = cached(state.scope)
  state = ingest(
    {
      scope: state.scope,
      seen: saved.seen.filter((id) => !saved.pending.includes(id)),
      pending: [],
    },
    lastFeed,
    true,
    saved.pending,
  )
  if (!state.pending.length) relinquish()
  emit()
  void claim()
}
function visibility() {
  if (document.hidden) {
    resuming = true
    relinquish()
  } else {
    void refreshReminders()
    void claim()
  }
}
function subscribe(fn: () => void) {
  listeners.add(fn)
  if (listeners.size === 1) {
    void refreshReminders()
    timer = setInterval(() => {
      if (!navigator.locks && owned && !document.hidden) {
        try {
          localStorage.setItem(
            cacheKey() + ':lease',
            JSON.stringify({ tab, until: Date.now() + 7000 }),
          )
        } catch {}
      }
      void refreshReminders()
      void claim()
    }, 3000)
    window.addEventListener('storage', sync)
    window.addEventListener('focus', visibility)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('huohuo-notification-test-sent', visibility)
    window.addEventListener('huohuo-attention-changed', visibility)
  }
  return () => {
    listeners.delete(fn)
    if (!listeners.size) {
      resuming = true
      clearInterval(timer)
      relinquish()
      window.removeEventListener('storage', sync)
      window.removeEventListener('focus', visibility)
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('huohuo-notification-test-sent', visibility)
      window.removeEventListener('huohuo-attention-changed', visibility)
    }
  }
}
export function useInteractionEnd(pending: unknown) {
  useLayoutEffect(() => observeInteraction(pending, interactionEnded), [pending])
}
export function useReminders() {
  return useSyncExternalStore(subscribe, () => snapshot)
}

/** Spend the one live opportunity even if the user is busy. Never replay after a modal. */
export function consumeFocus(id: string) {
  if (!owned || id !== focusCandidate) return false
  focusCandidate = undefined
  // With no exclusive lock or no durable storage, stay with the ordinary risk card.
  if (!navigator.locks || document.hidden) return false
  const key = 'focus:' + id
  if (reminderPresented(key)) return false
  markReminderPresented(key)
  return reminderPresented(key)
}

export function reminderPresented(id: string) {
  try {
    return JSON.parse(localStorage.getItem(cacheKey() + ':presented') || '[]').includes(id)
  } catch {
    return false
  }
}
export function markReminderPresented(id: string) {
  try {
    const key = cacheKey() + ':presented'
    const ids = JSON.parse(localStorage.getItem(key) || '[]')
    localStorage.setItem(key, JSON.stringify([...new Set([...ids, id])].slice(-1000)))
  } catch {}
}
