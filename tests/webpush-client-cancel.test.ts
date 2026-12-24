import assert from 'node:assert/strict'
import { test } from 'node:test'
import { browserPushIssue, browserSubscription, subscribeBrowser, UnsupportedPushServiceError } from '../product/ui/webpush/client.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
function environment(options: { permission?: string; permissionRequest?: () => Promise<string>; subscribe?: () => Promise<any>; getRegistration?: () => Promise<any>; save?: () => Promise<Response> } = {}) {
  const originals = new Map<string, PropertyDescriptor | undefined>(), requests: string[] = []
  let unsubscriptions = 0
  const local = { endpoint: 'https://unrecognized.push.example/private/device-token?credential=secret', options: {}, toJSON: () => ({ endpoint: 'https://push.example/fixture', keys: { p256dh: 'key', auth: 'auth' } }), unsubscribe: async () => { unsubscriptions++; return true } }
  const registration = { scope: 'https://huohuo.example/huohuo/webpush/', active: {}, pushManager: { getSubscription: async () => null, subscribe: options.subscribe || (async () => local) } }
  const values: Record<string, unknown> = {
    window: { isSecureContext: true, PushManager: {}, Notification: {} },
    navigator: { userAgent: 'Firefox', platform: 'Linux', maxTouchPoints: 0, serviceWorker: { register: async () => registration, getRegistration: options.getRegistration || (async () => registration) } },
    matchMedia: () => ({ matches: false }),
    Notification: { permission: options.permission || 'default', requestPermission: options.permissionRequest || (async () => 'granted') },
    fetch: async (_url: unknown, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      requests.push(body.operation)
      if (body.operation === 'initialize') return Response.json({ public_key: 'AQID' })
      return options.save ? options.save() : Response.json({ id: 'WPS_fixture', revision: 1 })
    },
  }
  for (const [key, value] of Object.entries(values)) { originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key)); Object.defineProperty(globalThis, key, { configurable: true, value }) }
  return { requests, local, unsubscriptions: () => unsubscriptions, restore() { for (const [key, descriptor] of originals) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key) } } }
}

test('permission request begins on the click stack, times out, and late permission cannot initialize/save', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const permission = deferred<string>(); let started = false
  const env = environment({ permissionRequest: () => { started = true; return permission.promise } })
  try {
    const result = subscribeBrowser('test')
    assert.equal(started, true)
    t.mock.timers.tick(20000)
    await assert.rejects(result, /授权超时/)
    permission.resolve('granted'); await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(env.requests, [])
  } finally { env.restore() }
})

test('cancel pending permission prevents all follow-up side effects', async () => {
  const permission = deferred<string>(), abort = new AbortController()
  const env = environment({ permissionRequest: () => permission.promise })
  try {
    const result = subscribeBrowser('test', false, { signal: abort.signal })
    abort.abort()
    await assert.rejects(result, { name: 'AbortError' })
    permission.resolve('granted'); await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(env.requests, [])
  } finally { env.restore() }
})

for (const mode of ['cancel', 'timeout'] as const) test(`${mode} pending push subscription preserves late local result without backend save or blind unsubscribe`, async (t) => {
  if (mode === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] })
  const pushed = deferred<any>(), entered = deferred<void>(), abort = new AbortController()
  const env = environment({ permission: 'granted', subscribe: () => { entered.resolve(); return pushed.promise } })
  try {
    const result = subscribeBrowser('test', false, { signal: abort.signal })
    await entered.promise
    if (mode === 'cancel') abort.abort(); else t.mock.timers.tick(30000)
    await assert.rejects(result, { name: mode === 'cancel' ? 'AbortError' : 'TimeoutError' })
    pushed.resolve(env.local); await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(env.requests, ['initialize'])
    assert.equal(env.unsubscriptions(), 0)
  } finally { env.restore() }
})

test('cancel an in-flight save never reports late success', async () => {
  const saved = deferred<Response>(), entered = deferred<void>(), abort = new AbortController()
  const env = environment({ permission: 'granted', save: () => { entered.resolve(); return saved.promise } })
  try {
    const result = subscribeBrowser('test', false, { signal: abort.signal })
    await entered.promise
    abort.abort()
    await assert.rejects(result, { name: 'AbortError' })
    saved.resolve(Response.json({ id: 'late', revision: 1 })); await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(env.requests, ['initialize', 'subscribe'])
    assert.equal(env.unsubscriptions(), 0)
  } finally { env.restore() }
})

test('initial browser subscription lookup is bounded and denied permission exits before any operation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const env = environment({ permission: 'denied', getRegistration: () => new Promise(() => {}) })
  try {
    assert.match(browserPushIssue(), /已拒绝通知/)
    await assert.rejects(subscribeBrowser('test'), /已拒绝通知/)
    assert.deepEqual(env.requests, [])
    const pending = browserSubscription()
    t.mock.timers.tick(15000)
    await assert.rejects(pending, /订阅超时/)
  } finally { env.restore() }
})


test('unsupported push service produces an actionable error with hostname only', async () => {
  const env = environment({ permission: 'granted', save: async () => Response.json({ detail: '不支持该推送服务地址，请使用受支持的浏览器' }, { status: 400 }) })
  try {
    await assert.rejects(subscribeBrowser('test'), (error: unknown) => {
      assert.ok(error instanceof UnsupportedPushServiceError)
      assert.equal(error.message, '这个浏览器暂时无法启用通知')
      assert.equal(error.hostname, 'unrecognized.push.example')
      assert.doesNotMatch(JSON.stringify(error), /private|device-token|credential|secret|endpoint|p256dh|auth/)
      return true
    })
    assert.deepEqual(env.requests, ['initialize', 'subscribe'])
    assert.equal(env.unsubscriptions(), 0)
  } finally { env.restore() }
})

test('unrelated save errors retain their original recovery message', async () => {
  const env = environment({ permission: 'granted', save: async () => Response.json({ detail: '配置已变化，请刷新后重试' }, { status: 409 }) })
  try { await assert.rejects(subscribeBrowser('test'), /配置已变化/) } finally { env.restore() }
})
