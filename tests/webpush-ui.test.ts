import assert from 'node:assert/strict'
import { test } from 'node:test'
import { safePushPayload, safePushUrl } from '../product/ui/webpush/payload.js'
import { createWebPushBridge } from '../product/ui/webpush/bridge.js'

const origin = 'https://huohuo.example'
const url = '/huohuo/open#huohuo-view=mandates&mandate=MND_' + 'a'.repeat(32)
test('push payload accepts only unexpired same-origin product coordinates', () => {
  assert.equal(safePushPayload({ id: 'message-1', title: '火火', body: '新提醒', url, expires_at: 200 }, origin, 100)?.url, origin + url)
  for (const candidate of ['https://evil.example' + url, '/?token=secret', '/huohuo/open#next=evil', '/huohuo/open?token=secret#huohuo-view=chat', '/huohuo/open#huohuo-view=chat&token=secret'])
    assert.equal(safePushUrl(candidate, origin), null)
  assert.equal(safePushPayload({ id: 'message-1', title: '火火', body: '新提醒', url, expires_at: 99 }, origin, 100), null)
  assert.equal(safePushPayload({ id: {}, url, expires_at: 200 }, origin, 100), null)
})

test('subscription bridge derives origin from authenticated Host/Origin, never body', async () => {
  const original = globalThis.fetch
  const calls: { url: string; body: any }[] = []
  globalThis.fetch = (async (input: any, init: any) => {
    calls.push({ url: String(input), body: JSON.parse(init.body) })
    return Response.json({ id: 'WPS_' + 'a'.repeat(32) })
  }) as typeof fetch
  try {
    const bridge = createWebPushBridge('http://127.0.0.1:18610', 'fixture-token')
    const request = (body: any, headers: Record<string, string> = {}) => new Request('http://dsh.internal/api/huohuo/webpush-command', {
      method: 'POST', headers: { 'content-type': 'application/json', Host: 'huohuo.example', Origin: origin, ...headers }, body: JSON.stringify(body),
    })
    const body = { operation: 'subscribe', label: '桌面', subscription: { endpoint: 'https://push.example/fixture', keys: { p256dh: 'key', auth: 'auth' } } }
    assert.equal((await bridge(request(body))).status, 200)
    assert.equal(calls[0].body.origin, origin)
    assert.equal(calls[0].url, 'http://127.0.0.1:18610/notifications/webpush/subscribe')
    assert.equal((await bridge(request({ ...body, origin: 'https://evil.example' }))).status, 400)
    assert.equal((await bridge(request(body, { Origin: 'https://evil.example' }))).status, 403)
    assert.equal((await bridge(request(body, { Origin: 'null' }))).status, 403)
    assert.equal(calls.length, 1)
    assert.equal((await bridge(request({ operation: 'remove', id: 'WPS_' + 'a'.repeat(32) }))).status, 400)
    assert.equal((await bridge(request({ operation: 'remove', id: 'WPS_' + 'a'.repeat(32), expected_revision: 2 }))).status, 200)
    assert.equal(calls[1].body.expected_revision, 2)
  } finally { globalThis.fetch = original }
})

test('strategy signal return coordinates stay bounded to the evolution view', () => {
  const target = '/huohuo/open#huohuo-view=evolution&strategy=STR_' + 'a'.repeat(24) + '&signal=SIG_' + 'b'.repeat(32)
  assert.equal(safePushUrl(target, origin), origin + target)
  assert.equal(safePushUrl(target.replace('evolution', 'chat'), origin), null)
  assert.equal(safePushUrl(target + '&token=secret', origin), null)
  assert.equal(safePushUrl(target.replace('STR_' + 'a'.repeat(24), 'pool'), origin), null)
})
