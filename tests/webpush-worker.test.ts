import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { runInNewContext } from 'node:vm'
import { installWebPushAssets } from '../product/ui/webpush/host.js'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function indexedDatabase(rows: Map<string, any>) {
  return { open() {
    const request: any = {}
    setImmediate(() => {
      request.result = { close() {}, transaction() {
        const tx: any = { objectStore: () => ({
          get(id: string) { const req: any = {}; setImmediate(() => { req.result = rows.get(id); req.onsuccess?.() }); return req },
          put(row: any) { rows.set(row.id, row) },
          openCursor() { const req: any = {}; setImmediate(() => { req.result = null; req.onsuccess?.(); setImmediate(() => tx.oncomplete?.()) }); return req },
        }) }
        return tx
      } }
      request.onsuccess?.()
    })
    return request
  } }
}

test('worker shows once across restarts, validates click destinations and never fetches business data', async () => {
  const bundle = await build({ entryPoints: ['product/ui/webpush/sw.ts'], bundle: true, write: false, platform: 'browser', format: 'iife' })
  const rows = new Map<string, any>(), shown: any[] = [], opened: string[] = []
  const setup = () => {
    const listeners = new Map<string, (event: any) => void>()
    runInNewContext(bundle.outputFiles[0].text, {
      URL, URLSearchParams, Date, Promise, indexedDB: indexedDatabase(rows),
      location: { origin: 'https://huohuo.example' },
      registration: { showNotification: async (...args: any[]) => { shown.push(args) } },
      clients: { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url) } },
      addEventListener: (name: string, callback: (event: any) => void) => listeners.set(name, callback),
    })
    return { listeners, async push(value: any) { let pending: Promise<unknown> | undefined; listeners.get('push')!({ data: { json: () => value }, waitUntil: (promise: Promise<unknown>) => { pending = promise } }); await pending }, async click(url: string) { let pending: Promise<unknown> | undefined; listeners.get('notificationclick')!({ notification: { close() {}, data: { url } }, waitUntil: (promise: Promise<unknown>) => { pending = promise } }); await pending } }
  }
  const payload = { id: 'instance:decision:fixture', title: '火火 · 新提醒', body: '有新的事项需要查看。', url: '/huohuo/open#huohuo-view=notifications', expires_at: Date.now() / 1000 + 3600 }
  let worker = setup()
  assert.equal(worker.listeners.has('fetch'), false)
  await Promise.all([worker.push(payload), worker.push(payload)])
  assert.equal(shown.length, 1)
  worker = setup()
  await worker.push(payload)
  assert.equal(shown.length, 1)
  await worker.push({ ...payload, id: 'expired', expires_at: 1 })
  assert.equal(shown.length, 1)
  await worker.click('https://evil.example/huohuo/open#huohuo-view=chat')
  assert.equal(opened.length, 0)
  await worker.click(payload.url)
  assert.deepEqual(opened, ['https://huohuo.example' + payload.url])
})

test('public push assets preserve Host/method gates and contain no authentication credentials', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-webpush-assets-'))
  await writeFile(join(dir, 'webpush-sw.js'), '/* fixture push worker */')
  await writeFile(join(dir, 'brand.png'), Buffer.from([137, 80, 78, 71]))
  const routes = new Map<string, any>(), injections: any[] = []
  const ctx = {
    webServer: { register: (route: any) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    connection: { requestRejection: (req: any) => req.headers.host?.startsWith('127.0.0.1:') ? 401 : 403 },
    effect: (fn: () => unknown) => fn(),
    on: (_name: string, fn: (rows: any[]) => void) => fn(injections),
  }
  installWebPushAssets(ctx as any, pathToFileURL(dir + '/'), pathToFileURL(dir + '/'))
  const server = createServer((req, res) => { void routes.get(new URL(req.url!, 'http://fixture').pathname)?.handler(req, res) }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as any).port
  try {
    const sw = await fetch(origin + '/huohuo/webpush/sw.js')
    assert.equal(sw.status, 200)
    assert.match(sw.headers.get('content-type')!, /javascript/)
    assert.equal(sw.headers.get('service-worker-allowed'), null)
    assert.equal((await fetch(origin + '/huohuo/webpush/sw.js?token=secret')).status, 400)
    assert.equal((await fetch(origin + '/huohuo/webpush/sw.js', { method: 'POST' })).status, 405)
    const manifest = await (await fetch(origin + '/huohuo/manifest.webmanifest')).json()
    assert.equal(manifest.start_url, '/')
    assert.equal(manifest.display, 'standalone')
    assert.doesNotMatch(JSON.stringify(manifest), /token|endpoint|private_key/)
    assert.match(injections[0].html, /rel="manifest"/)
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); await rm(dir, { recursive: true, force: true }) }
})
