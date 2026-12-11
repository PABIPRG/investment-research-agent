import test from 'node:test'
import assert from 'node:assert/strict'
import { createDataSourceBridge, dataSourcePaths } from '../product/ui/data-sources/bridge.js'
import { createDataSourceTools } from '../product/chat/data-source-tools.js'

const exec = { agent: { session: { id: 'session-a' } }, callId: 'call-a', signal: new AbortController().signal } as any
const selected = { answers: [{ id: 'business-confirm', selected: ['确认执行'] }] }
const providerFixture = {
  provider_id: 'tushare_pro',
  display_name: 'Tushare Pro BYOK',
  tier: 'L2',
  tier_label: '用户自带凭证 (BYOK)',
  provider_kind: 'builtin',
  enabled: false,
  priority: 15,
  configured: true,
  capabilities: ['daily_ohlcv', 'index_daily'],
  health: { status: 'unknown', consecutive_failures: 0, circuit_open_until: 0, last_error_code: null, last_error_message: null, last_checked_at: null },
  description: 'Tushare Pro 数据服务。',
  public_config: { configured: true, secret_saved: { token: true }, endpoint: 'https://api.tushare.pro' },
}
const route = async (url: any) => {
  const target = String(url)
  if (target.endsWith('/data-plane/providers'))
    return Response.json({ providers: [providerFixture], cache_stats: { total_bars: 2, symbols: 1, breakdown: [] }, supported_kinds: ['builtin'] })
  if (target.endsWith('/data-plane/test-connection'))
    return Response.json({ result: { status: 'healthy', provider_id: 'tushare_pro', latency_ms: 12.3, message: '连接正常', error_code: null }, provider: providerFixture, providers: [], token: 'LEAK-TOP' })
  if (target.endsWith('/data-plane/preferences')) return Response.json({ providers: [providerFixture] })
  if (target.endsWith('/data-plane/config')) return Response.json({ provider: providerFixture, providers: [] })
  if (target.endsWith('/data-plane/cache/invalidate')) return Response.json({ deleted: 2, cache_stats: { total_bars: 0, symbols: 0, breakdown: [] } })
  return Response.json({ available: true })
}
const postCommand = (body: unknown, headers?: Record<string, string>) =>
  new Request('http://localhost/api/huohuo/data-plane-command', {
    method: 'POST',
    headers: headers ?? { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

test('数据平面桥限定本机地址；GET 代理 providers，拒绝 query 与错误方法', async () => {
  assert.throws(() => createDataSourceBridge('https://example.com', 'token'))
  assert.throws(() => createDataSourceBridge('http://user@127.0.0.1:18610', 'token'))
  assert.deepEqual(dataSourcePaths, ['/api/huohuo/data-sources', '/api/huohuo/data-source-command', '/api/huohuo/data-plane', '/api/huohuo/data-plane-command'])
  const previous = globalThis.fetch
  let target = ''
  try {
    globalThis.fetch = async (url: any) => {
      target = String(url)
      return route(url)
    }
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    const ok = await bridge(new Request('http://localhost/api/huohuo/data-plane'))
    assert.equal(ok.status, 200)
    assert.ok(target.endsWith('/data-plane/providers'))
    assert.equal(ok.headers.get('Cache-Control'), 'no-store')
    assert.equal(ok.headers.get('X-Content-Type-Options'), 'nosniff')
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-plane?principal=other'))).status, 405)
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-plane', { method: 'DELETE' }))).status, 405)
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-plane', { method: 'PUT' }))).status, 405)
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-plane-command'))).status, 405)
  } finally {
    globalThis.fetch = previous
  }
})

test('命令白名单分发六个操作；未知外层字段与身份注入一律不透传', async () => {
  const previous = globalThis.fetch
  const sent: Array<{ path: string; body: any }> = []
  try {
    globalThis.fetch = async (url: any, init: any) => {
      sent.push({ path: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return Response.json({ providers: [] })
    }
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    const cases: Array<[unknown, string, unknown]> = [
      [{ operation: 'preferences', updates: [{ provider_id: 'baostock', enabled: false }], token: 'leak' }, '/data-plane/preferences', { updates: [{ provider_id: 'baostock', enabled: false }] }],
      [{ operation: 'config', provider_id: 'tushare_pro', patch: { token: 'NEW' }, junk: 1 }, '/data-plane/config', { provider_id: 'tushare_pro', patch: { token: 'NEW' } }],
      [{ operation: 'test_connection', provider_id: 'tushare_pro' }, '/data-plane/test-connection', { provider_id: 'tushare_pro' }],
      [{ operation: 'register_custom' }, '/data-plane/custom-providers', {}],
      [{ operation: 'register_custom', spec: { provider_kind: 'http_custom' } }, '/data-plane/custom-providers', { provider_kind: 'http_custom' }],
      [{ operation: 'delete_custom', provider_id: 'x' }, '/data-plane/custom-providers/delete', { provider_id: 'x' }],
      [{ operation: 'cache_invalidate', symbol: '600519', asset_class: 'a_share', adjustment: 'none', junk: 2 }, '/data-plane/cache/invalidate', { symbol: '600519', asset_class: 'a_share', adjustment: 'none' }],
    ]
    for (const [body, path, payload] of cases) {
      sent.length = 0
      assert.equal((await bridge(postCommand(body))).status, 200)
      assert.ok(sent[0].path.endsWith(path), `${String(body)} → ${sent[0].path}`)
      assert.deepEqual(sent[0].body, payload)
    }
    const rejected: unknown[] = [
      { operation: 'nope' },
      { operation: 'preferences', updates: [{ provider_id: 'baostock' }], principal: 'bob' },
      { operation: 'preferences', updates: [{ provider_id: 'baostock' }], session_id: 'x' },
      { operation: 'preferences' },
      { operation: 'config', provider_id: 'tushare_pro' },
      { operation: 'delete_custom' },
      { operation: 'cache_invalidate' },
      [],
      5,
    ]
    for (const body of rejected) {
      sent.length = 0
      const response = await bridge(postCommand(body))
      assert.equal(response.status, 400)
      assert.deepEqual(await response.json(), { error: '操作无效' })
      assert.equal(sent.length, 0)
    }
    assert.equal((await bridge(postCommand('not json'))).status, 400)
    assert.equal((await bridge(postCommand('{}', { 'Content-Type': 'text/plain' }))).status, 400)
    assert.equal((await bridge(postCommand({ operation: 'cache_invalidate', symbol: 'x'.repeat(17000) }))).status, 400)
  } finally {
    globalThis.fetch = previous
  }
})

test('后端结构化错误码原样透传；网络失败返回 503 安全提示', async () => {
  const previous = globalThis.fetch
  try {
    globalThis.fetch = async () =>
      Response.json(
        { error: 'UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION', code: 'UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION', detail: '当前版本暂不支持 http_custom 类型数据源', details: { provider_kind: 'http_custom' } },
        { status: 400 },
      )
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    const response = await bridge(postCommand({ operation: 'register_custom', spec: { provider_kind: 'http_custom' } }))
    assert.equal(response.status, 400)
    const data = await response.json()
    assert.equal(data.code, 'UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION')
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    globalThis.fetch = async () => {
      throw new Error('offline')
    }
    const read = await bridge(new Request('http://localhost/api/huohuo/data-plane'))
    assert.equal(read.status, 503)
    assert.match((await read.json()).error, /读取失败/)
    const write = await bridge(postCommand({ operation: 'test_connection', provider_id: 'tushare_pro' }))
    assert.equal(write.status, 503)
    assert.match((await write.json()).error, /连接中断/)
  } finally {
    globalThis.fetch = previous
  }
})

test('产业链图谱旧端点保持可用且校验不变', async () => {
  const previous = globalThis.fetch
  const sent: Array<{ path: string; method: string; body: any }> = []
  try {
    globalThis.fetch = async (url: any, init: any) => {
      sent.push({ path: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return Response.json({ available: true })
    }
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-sources'))).status, 200)
    assert.ok(sent.at(-1)!.path.endsWith('/industry-chain'))
    assert.equal(sent.at(-1)!.method, 'GET')
    const prepare = await bridge(new Request('http://localhost/api/huohuo/data-source-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'prepare', action: 'refresh', request_key: 'k1', payload: { acknowledge_source_terms: true } }),
    }))
    assert.equal(prepare.status, 200)
    assert.ok(sent.at(-1)!.path.endsWith('/industry-chain/prepare'))
    assert.equal(sent.at(-1)!.body.session_id, 'ui-data-sources-owner')
    assert.equal(sent.at(-1)!.body.action, 'refresh')
    const query = await bridge(new Request('http://localhost/api/huohuo/data-source-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'query', path: '/companies', params: { keyword: '茅台', limit: 5 } }),
    }))
    assert.equal(query.status, 200)
    assert.ok(sent.at(-1)!.path.endsWith('/industry-chain/query'))
    assert.equal(sent.at(-1)!.body.session_id, undefined)
    assert.equal(sent.at(-1)!.body.path, '/companies')
    assert.equal((await bridge(new Request('http://localhost/api/huohuo/data-source-command', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operation: 'prepare', action: 'inject' }),
    }))).status, 400)
  } finally {
    globalThis.fetch = previous
  }
})

test('read_data_sources 即使响应含意外字段也绝不泄露明文密钥', async () => {
  const previous = globalThis.fetch
  try {
    globalThis.fetch = async () =>
      Response.json({
        providers: [
          {
            ...providerFixture,
            public_config: { ...providerFixture.public_config, token: 'PLAINTEXT-LEAK' },
            token: 'PLAINTEXT-LEAK',
            runtime_config: { token: 'PLAINTEXT-LEAK' },
          },
        ],
        cache_stats: { total_bars: 2, symbols: 1, breakdown: [], extra: 'LEAK' },
        secret_leak: 'PLAINTEXT-LEAK',
      })
    const tools = createDataSourceTools('http://127.0.0.1:18610', 'test')
    const result = (await tools.find((t) => t.name === 'read_data_sources')!.execute({}, exec)) as any
    const text = JSON.stringify(result)
    assert.ok(!text.includes('PLAINTEXT-LEAK'))
    assert.ok(!text.includes('runtime_config'))
    const provider = result.data.providers[0]
    assert.equal(provider.secret_saved.token, true)
    assert.deepEqual(Object.keys(provider).sort(), [
      'capabilities', 'configured', 'description', 'display_name', 'enabled', 'health',
      'priority', 'provider_id', 'provider_kind', 'secret_saved', 'tier', 'tier_label',
    ])
    assert.deepEqual(result.data.cache_stats, { total_bars: 2, symbols: 1, breakdown: [] })
  } finally {
    globalThis.fetch = previous
  }
})

test('manage_data_sources 未经原生确认（取消/空选择/中止）绝不发起写请求', async () => {
  const previous = globalThis.fetch
  try {
    let writes = 0
    globalThis.fetch = async (url: any, init: any) => {
      if (init?.method === 'POST') writes++
      return route(url)
    }
    const args = { action: 'update_preferences', provider_id: 'tushare_pro', enabled: true }
    for (const answer of [{ answers: [] }, { answers: [{ id: 'business-confirm', selected: ['取消'] }] }, { pending: true }]) {
      const tools = createDataSourceTools('http://127.0.0.1:18610', 'test', async () => answer)
      assert.equal((await tools.find((t) => t.name === 'manage_data_sources')!.execute(args, exec) as any).saved, false)
    }
    const abort = new AbortController()
    abort.abort()
    const tools = createDataSourceTools('http://127.0.0.1:18610', 'test', async () => selected)
    assert.equal((await tools.find((t) => t.name === 'manage_data_sources')!.execute(args, { ...exec, signal: abort.signal }) as any).saved, false)
    assert.equal(writes, 0)
  } finally {
    globalThis.fetch = previous
  }
})

test('确认后精确提交约定字段并展示前后对比', async () => {
  const previous = globalThis.fetch
  try {
    let body: any
    let questions: any[] = []
    globalThis.fetch = async (url: any, init: any) => {
      if (init?.body) body = JSON.parse(String(init.body))
      return route(url)
    }
    const tools = createDataSourceTools('http://127.0.0.1:18610', 'test', async (q: any[]) => {
      questions = q
      return selected
    })
    const manage = tools.find((t) => t.name === 'manage_data_sources')!
    const result = (await manage.execute({ action: 'update_preferences', provider_id: 'tushare_pro', enabled: true, priority: 10 }, exec)) as any
    assert.equal(result.ok, true)
    assert.deepEqual(body, { updates: [{ provider_id: 'tushare_pro', enabled: true, priority: 10 }] })
    assert.match(questions[0].question, /Tushare Pro BYOK/)
    assert.match(questions[0].question, /停用 → 启用/)
    assert.match(questions[0].question, /15 → 10/)
    body = undefined
    const cleared = (await manage.execute({ action: 'clear_config', provider_id: 'tushare_pro' }, exec)) as any
    assert.equal(cleared.ok, true)
    assert.deepEqual(body, { provider_id: 'tushare_pro', patch: { clear: true } })
    assert.match(questions.at(-1).question, /不可恢复/)
    body = undefined
    const cleaned = (await manage.execute({ action: 'invalidate_cache', symbol: '600519', asset_class: 'a_share' }, exec)) as any
    assert.equal(cleaned.ok, true)
    assert.deepEqual(body, { symbol: '600519', asset_class: 'a_share' })
    assert.equal(cleaned.data.deleted, 2)
  } finally {
    globalThis.fetch = previous
  }
})

test('test_connection 只返回脱敏探针结果', async () => {
  const previous = globalThis.fetch
  try {
    globalThis.fetch = async (url: any) => route(url)
    const tools = createDataSourceTools('http://127.0.0.1:18610', 'test')
    const manage = tools.find((t) => t.name === 'manage_data_sources')!
    const result = (await manage.execute({ action: 'test_connection', provider_id: 'tushare_pro' }, exec)) as any
    assert.equal(result.ok, true)
    assert.equal(result.data.result.status, 'healthy')
    assert.equal(result.data.result.latency_ms, 12.3)
    const text = JSON.stringify(result)
    assert.ok(!text.includes('LEAK-TOP'))
    assert.ok(!text.includes('public_config'))
  } finally {
    globalThis.fetch = previous
  }
})

test('manage_data_sources 拒绝参数组合缺失、越界与密钥字段', async () => {
  const previous = globalThis.fetch
  try {
    let writes = 0
    globalThis.fetch = async (url: any, init: any) => {
      if (init?.method === 'POST') writes++
      return route(url)
    }
    const manage = createDataSourceTools('http://127.0.0.1:18610', 'test', async () => selected).find((t) => t.name === 'manage_data_sources')!
    assert.equal((await manage.execute({ action: 'update_preferences' }, exec) as any).ok, false)
    assert.equal((await manage.execute({ action: 'update_preferences', provider_id: 'tushare_pro' }, exec) as any).ok, false)
    assert.equal((await manage.execute({ action: 'test_connection' }, exec) as any).ok, false)
    assert.equal((await manage.execute({ action: 'invalidate_cache' }, exec) as any).ok, false)
    await assert.rejects(manage.execute({ action: 'test_connection', provider_id: 'tushare_pro', token: 'abc' }, exec), /未允许字段/)
    await assert.rejects(manage.execute({ action: 'clear_config', provider_id: 'x', config: { token: 'abc' } }, exec), /未允许字段/)
    await assert.rejects(manage.execute({ action: 'update_preferences', provider_id: 'x', priority: 0 }, exec), /数值越界/)
    assert.equal(writes, 0)
  } finally {
    globalThis.fetch = previous
  }
})