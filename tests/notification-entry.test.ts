import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { installNotificationEntry } from '../product/ui/notification-entry/host.js'
import { publicAssetStatus } from '../product/ui/dsh/web-host.js'
import { authenticationToken, reminderDestination } from '../product/ui/notification-entry/target.js'

test('入口只恢复已校验的产品定位，不接受跳转地址或凭据', () => {
  const hash = '#huohuo-view=mandates&mandate=MND_' + 'a'.repeat(32) + '&decision=DEC_' + 'b'.repeat(32)
  assert.equal(reminderDestination(hash), '/' + hash)
  for (const value of ['#next=https://evil.example', '#huohuo-view=chat&token=secret', '#huohuo-view=mandates&mandate=other', '#huohuo-view=chat&huohuo-view=chat', ''])
    assert.equal(reminderDestination(value), null)
})

test('只提取同站根路径认证凭据，不导航到粘贴的 URL', () => {
  const token = 'fixture-only-token-abcdefghijklmnop'
  assert.equal(authenticationToken(token, 'https://huohuo.example'), token)
  assert.equal(authenticationToken('https://huohuo.example/?token=' + token, 'https://huohuo.example'), token)
  for (const value of ['https://evil.example/?token=' + token, 'https://huohuo.example/connect?token=' + token, 'https://huohuo.example/?token=a&token=b', 'https://huohuo.example/?token=' + token + '&next=evil', '<script>'])
    assert.equal(authenticationToken(value, 'https://huohuo.example'), null)
})

test('新宿主先做连接准入，静态入口仍拒绝查询参数、写请求和无法确认的宿主接口', () => {
  const status = (connection: object, method = 'GET', url = '/huohuo/open') =>
    publicAssetStatus({ connection } as any, { method, url } as any)
  const modern = { admit() { assert.fail('DSH owns admission before dispatch') } }
  assert.equal(status(modern), 200)
  assert.equal(status(modern, 'HEAD'), 200)
  assert.equal(status(modern, 'GET', '/huohuo/open?next=example'), 400)
  assert.equal(status(modern, 'POST'), 405)
  assert.equal(status({}), 403)
})

test('公开入口不输出业务或凭据；保留 DSH Host 门禁与方法限制', async () => {
  const routes = new Map<string, any>()
  const disposed: (() => void)[] = []
  const ctx = {
    webServer: { register: (route: any) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    connection: { requestRejection: (req: any) => req.headers.host?.startsWith('127.0.0.1:') && req.headers['sec-fetch-site'] !== 'cross-site' ? 401 : 403 },
    effect: (effect: () => () => void) => { disposed.push(effect()) },
  }
  installNotificationEntry(ctx as any)
  assert.deepEqual([...routes.keys()], ['/huohuo/open', '/huohuo/open.js', '/huohuo/open.css'])
  for (const route of routes.values()) assert.equal(route.auth, 'anonymous')
  const server = createServer((req, res) => {
    const route = routes.get(new URL(req.url!, 'http://fixture').pathname)
    if (!route) { res.writeHead(404); res.end(); return }
    void route.handler(req, res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + (server.address() as any).port
  try {
    const response = await fetch(origin + '/huohuo/open')
    assert.equal(response.status, 200)
    assert.equal((await fetch(origin + '/huohuo/open', { headers: { 'sec-fetch-site': 'cross-site', Origin: 'https://notification.example' } })).status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.match(response.headers.get('content-security-policy')!, /frame-ancestors 'none'/)
    assert.equal(response.headers.get('set-cookie'), null)
    const body = await response.text()
    assert.match(body, /查看这次提醒/)
    // Recovery must use the public login-aware entry, never a bare protected root.
    for (const [view, label] of [['activity', '前往动态'], ['chat', '返回火火首页']]) {
      assert.ok(body.includes(`href="/huohuo/open#huohuo-view=${view}">${label}</a>`))
      assert.equal(reminderDestination(`#huohuo-view=${view}`), `/#huohuo-view=${view}`)
    }
    assert.doesNotMatch(body, /MND_|DEC_|user_token|worker_token|\?token=/)
    assert.equal((await fetch(origin + '/huohuo/open', { method: 'POST' })).status, 405)
    const forbidden = await new Promise<number>(resolve => {
      const req = request(origin + '/huohuo/open', { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode!) })
      req.end()
    })
    assert.equal(forbidden, 403)
    assert.equal((await fetch(origin + '/huohuo/open?token=do-not-reflect')).status, 400)
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    disposed.forEach(dispose => dispose())
    assert.equal(routes.size, 0)
  }
})
