import { safePushPayload, safePushUrl } from './payload.js'
type WindowClient = {
  url: string
  focus(): Promise<unknown>
  navigate(url: string): Promise<WindowClient | null>
}
const worker = globalThis as unknown as {
  location: Location
  registration: ServiceWorkerRegistration
  clients: {
    matchAll(options: unknown): Promise<WindowClient[]>
    openWindow(url: string): Promise<unknown>
  }
  addEventListener(name: string, listener: (event: any) => void): void
}
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('huohuo-webpush-v1', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('shown', { keyPath: 'id' })
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })
}
async function wasShown(id: string): Promise<boolean> {
  const db = await database()
  try {
    return await new Promise<boolean>((resolve, reject) => {
      const read = db.transaction('shown').objectStore('shown').get(id)
      read.onsuccess = () => resolve(!!read.result)
      read.onerror = () => reject(read.error)
    })
  } finally {
    db.close()
  }
}
async function remember(id: string, expires: number) {
  const db = await database()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('shown', 'readwrite'),
        store = tx.objectStore('shown')
      store.put({ id, expires })
      const cursor = store.openCursor()
      cursor.onsuccess = () => {
        const row = cursor.result
        if (!row) return
        if (row.value.expires < Date.now() / 1000) row.delete()
        row.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}
// Serialize deliveries in this worker; persistent receipt + tag also survive reload/restart.
let deliveries = Promise.resolve()
worker.addEventListener('push', (event) => {
  let value: unknown
  try {
    value = event.data?.json()
  } catch {
    return
  }
  const payload = safePushPayload(value, worker.location.origin)
  if (!payload) return
  deliveries = deliveries
    .catch(() => {})
    .then(async () => {
      if (await wasShown(payload.id)) return
      await worker.registration.showNotification(payload.title, {
        body: payload.body,
        tag: payload.id,
        icon: '/huohuo/webpush/icon.png',
        data: { url: payload.url },
      })
      await remember(payload.id, payload.expires_at)
    })
  event.waitUntil(deliveries)
})
worker.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = safePushUrl(event.notification.data?.url, worker.location.origin)
  if (!url) return
  event.waitUntil(
    (async () => {
      const clients = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of clients) {
        const current = new URL(client.url)
        if (
          current.origin === worker.location.origin &&
          ['/', '/huohuo/open'].includes(current.pathname)
        ) {
          const target = await client.navigate(url)
          if (target) {
            await target.focus()
            return
          }
        }
      }
      await worker.clients.openWindow(url)
    })(),
  )
})
// No fetch handler, cache, clients.claim or business API access: DSH keeps its own lifecycle.
