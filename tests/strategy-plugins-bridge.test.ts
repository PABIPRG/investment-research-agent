import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { createStrategyBridge, strategyPaths } from '../product/ui/strategies/bridge.js'
import { createStrategyTools } from '../product/chat/strategy-tools.js'

const builtinPlugin = {
  package_id: 'builtin.huohuo.ma_cross',
  version: '1.0.0',
  tier: 'tier1_declarative',
  trust_level: 'builtin',
  status: 'installed',
  builtin: true,
  display_name: '均线交叉',
  summary: '快慢均线交叉规则',
  data_requirements: { requires_volume_verified: false },
  params_schema: {
    type: 'object',
    properties: { fast: { type: 'integer', default: 5, minimum: 2, maximum: 60 } },
  },
}
const customPlugin = {
  package_id: 'demo.trend_filter',
  version: '1.2.0',
  tier: 'tier1_declarative',
  trust_level: 'local_manual',
  status: 'installed',
  builtin: false,
  display_name: '双均线趋势过滤',
  summary: '趋势过滤规则',
  data_requirements: { requires_volume_verified: true },
  params_schema: {
    type: 'object',
    properties: {
      fast_window: { type: 'integer', default: 5, minimum: 2, maximum: 60 },
      slow_window: { type: 'integer', default: 20, minimum: 5, maximum: 240 },
    },
    cross_constraints: [
      { op: 'lt', left: 'fast_window', right: 'slow_window', message: '快窗口必须小于慢窗口' },
    ],
  },
}
const disabledPlugin = {
  ...customPlugin,
  package_id: 'demo.paused',
  version: '0.9.0',
  status: 'disabled',
  display_name: '暂停的包',
}

/** 本地 mock sidecar：记录每条转发并按路径返回受控夹具。 */
function mockSidecar() {
  const seen: { method?: string; url?: string; token?: string; body?: any }[] = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    seen.push({
      method: req.method,
      url: req.url,
      token: req.headers.authorization,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined,
    })
    const reply = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    const url = req.url ?? ''
    if (req.method === 'GET' && url === '/strategies')
      return reply({ strategies: [], runs: [], state_version: 'v1' })
    if (req.method === 'GET' && url === '/strategies/plugins')
      return reply({ plugins: [builtinPlugin, disabledPlugin, customPlugin] })
    if (req.method === 'POST' && url === '/strategies/prepare')
      return reply({ preview_id: 'pv-1', request_key: 'rk-1', summary: '受控策略范围' })
    if (req.method === 'POST' && url === '/strategies/commit')
      return reply({ run: { status: 'completed' } })
    if (req.method === 'POST' && url === '/strategies/cancel')
      return reply({ cancelled: true, run_id: 'run-1' })
    if (req.method === 'POST' && url === '/strategies/query')
      return reply({ strategies: [], runs: [], state_version: 'v1' })
    if (req.method === 'POST' && url.startsWith('/strategies/plugins/')) {
      const operation = url.slice('/strategies/plugins/'.length)
      if (operation === 'preview-install')
        return reply({
          package_id: 'demo.trend_filter',
          version: '1.2.0',
          display_name: '双均线趋势过滤',
          checksum_sha256: 'ab'.repeat(32),
        })
      if (operation === 'install') return reply(customPlugin)
      if (operation === 'status') return reply({ ...customPlugin, status: 'disabled' })
      if (operation === 'uninstall')
        return reply({
          package_id: 'demo.trend_filter',
          version: '1.2.0',
          status: 'uninstalled',
          files_removed: true,
          preserved_for_references: false,
        })
      if (operation === 'export')
        return reply({ package_id: 'demo.trend_filter', version: '1.2.0', zip_base64: 'UEsDBg==' })
    }
    return reply({ detail: '未知策略操作' }, 400)
  })
  return { server, seen }
}

const listen = async (server: ReturnType<typeof createServer>) => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}
const close = async (server: ReturnType<typeof createServer>) =>
  new Promise<void>((r) => server.close(() => r()))
const exec = {
  agent: { session: { id: 'session-a' } },
  callId: 'call-a',
  signal: new AbortController().signal,
} as any
const approved = { answers: [{ id: 'strategy-confirm', selected: ['确认执行'] }] }
const pluginCommand = (body: unknown, headers?: Record<string, string>) =>
  new Request('http://dsh.internal/api/huohuo/strategy-plugin-command', {
    method: 'POST',
    headers: headers ?? { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
const legacyCommand = (body: unknown) =>
  new Request('http://dsh.internal/api/huohuo/strategy-command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })

test('策略包桥限定路径；GET 目录转发并携带 no-store 与 nosniff', async () => {
  assert.deepEqual(strategyPaths, [
    '/api/huohuo/strategies',
    '/api/huohuo/strategy-command',
    '/api/huohuo/strategy-plugins',
    '/api/huohuo/strategy-plugin-command',
  ])
  const { server, seen } = mockSidecar()
  const address = await listen(server)
  try {
    assert.throws(() => createStrategyBridge('https://example.com', 'token'))
    const bridge = createStrategyBridge(address, 'server-only')
    const ok = await bridge(new Request('http://dsh.internal/api/huohuo/strategy-plugins'))
    assert.equal(ok.status, 200)
    assert.equal(ok.headers.get('cache-control'), 'no-store')
    assert.equal(ok.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(seen.at(-1)?.url, '/strategies/plugins')
    assert.equal(seen.at(-1)?.method, 'GET')
    assert.equal(seen.at(-1)?.token, 'Bearer server-only')
    assert.deepEqual(
      (await ok.json()).plugins.map((p: any) => p.package_id),
      ['builtin.huohuo.ma_cross', 'demo.paused', 'demo.trend_filter'],
    )
    assert.equal(
      (await bridge(new Request('http://dsh.internal/api/huohuo/strategy-plugins?principal=other'))).status,
      405,
    )
    assert.equal(
      (await bridge(new Request('http://dsh.internal/api/huohuo/strategy-plugins', { method: 'DELETE' }))).status,
      405,
    )
    assert.equal(seen.length, 1)
  } finally {
    await close(server)
  }
})

test('策略包命令桥：五个白名单操作转发，身份字段与超限请求一律 400 且不落地', async () => {
  const { server, seen } = mockSidecar()
  const address = await listen(server)
  try {
    const bridge = createStrategyBridge(address, 'server-only')
    const cases: Array<[unknown, string, unknown]> = [
      [{ operation: 'preview-install', zip_base64: 'UEsDBg==' }, '/strategies/plugins/preview-install', { zip_base64: 'UEsDBg==' }],
      [{ operation: 'install', zip_base64: 'UEsDBg==' }, '/strategies/plugins/install', { zip_base64: 'UEsDBg==' }],
      [{ operation: 'status', package_id: 'demo.trend_filter', version: '1.2.0', status: 'disabled' }, '/strategies/plugins/status', { package_id: 'demo.trend_filter', version: '1.2.0', status: 'disabled' }],
      [{ operation: 'uninstall', package_id: 'demo.trend_filter', version: '1.2.0' }, '/strategies/plugins/uninstall', { package_id: 'demo.trend_filter', version: '1.2.0' }],
      [{ operation: 'export', package_id: 'demo.trend_filter', version: '1.2.0' }, '/strategies/plugins/export', { package_id: 'demo.trend_filter', version: '1.2.0' }],
    ]
    for (const [body, path, payload] of cases) {
      const response = await bridge(pluginCommand(body))
      assert.equal(response.status, 200, `${String(body)} → ${path}`)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(seen.at(-1)?.url, path)
      assert.deepEqual(seen.at(-1)?.body, payload)
    }
    const rejected: unknown[] = [
      { operation: 'restart' },
      { operation: 'nope' },
      { operation: 'status', package_id: 'x', session_id: 'forged' },
      { operation: 'export', package_id: 'x', principal: 'bob' },
      { operation: 'install', zip_base64: 'x', session_id: 'forged', principal: 'bob' },
      [],
      5,
    ]
    for (const body of rejected) {
      const before = seen.length
      const response = await bridge(pluginCommand(body))
      assert.equal(response.status, 400)
      assert.equal(seen.length, before)
    }
    assert.equal((await bridge(pluginCommand('not json'))).status, 400)
    assert.equal((await bridge(pluginCommand('{}', { 'Content-Type': 'text/plain' }))).status, 400)
    assert.equal(
      (await bridge(new Request('http://dsh.internal/api/huohuo/strategy-plugin-command'))).status,
      405,
    )
    // 安装类允许 3,200,000 字节；其余操作允许 20,000 字节。
    const beforeOversize = seen.length
    assert.equal((await bridge(pluginCommand({ operation: 'preview-install', zip_base64: 'A'.repeat(3_200_000) }))).status, 400)
    assert.equal((await bridge(pluginCommand({ operation: 'install', zip_base64: 'A'.repeat(3_200_000) }))).status, 400)
    assert.equal((await bridge(pluginCommand({ operation: 'status', package_id: 'x'.repeat(21_000), version: '1.0.0', status: 'disabled' }))).status, 400)
    assert.equal((await bridge(pluginCommand({ operation: 'uninstall', package_id: 'x'.repeat(21_000) }))).status, 400)
    assert.equal(seen.length, beforeOversize)
    // 上限以内的安装请求正常转发。
    assert.equal((await bridge(pluginCommand({ operation: 'preview-install', zip_base64: 'A'.repeat(1_000) }))).status, 200)
  } finally {
    await close(server)
  }
})

test('既有策略路由零回归：GET 目录、会话注入、方法白名单与原有响应头不变', async () => {
  const { server, seen } = mockSidecar()
  const address = await listen(server)
  try {
    const bridge = createStrategyBridge(address, 'server-only')
    const get = await bridge(new Request('http://dsh.internal/api/huohuo/strategies'))
    assert.equal(get.status, 200)
    assert.equal(get.headers.get('cache-control'), 'no-store')
    assert.equal(get.headers.get('x-content-type-options'), null)
    assert.equal(seen.at(-1)?.url, '/strategies')
    assert.equal(seen.at(-1)?.method, 'GET')
    assert.equal((await bridge(new Request('http://dsh.internal/api/huohuo/strategies?x=1'))).status, 405)
    const query = (payload: object) => bridge(new Request('http://dsh.internal/api/huohuo/strategies', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    }))
    const page = {strategy_id: 'STR_one', evolution_page: 2, changes_only: true}
    assert.equal((await query(page)).status, 200)
    assert.equal(seen.at(-1)?.url, '/strategies/query')
    assert.deepEqual(seen.at(-1)?.body, page)
    for (const extra of [{session_id:'forged'}, {principal:'bob'}, {operation:'apply'}, {evolution_page:0}, {changes_only:1}])
      assert.equal((await query({...page, ...extra})).status, 400)
    assert.equal((await bridge(new Request('http://dsh.internal/api/huohuo/strategy-command'))).status, 405)
    const prepare = await bridge(legacyCommand({ operation: 'prepare', action: 'create', payload: {} }))
    assert.equal(prepare.status, 200)
    assert.equal(seen.at(-1)?.url, '/strategies/prepare')
    assert.equal(seen.at(-1)?.body.session_id, 'ui-strategy-owner')
    assert.equal(seen.at(-1)?.body.action, 'create')
    const cancel = await bridge(legacyCommand({ operation: 'cancel', run_id: 'run-1' }))
    assert.equal(cancel.status, 200)
    assert.equal(seen.at(-1)?.url, '/strategies/cancel')
    assert.deepEqual(seen.at(-1)?.body, { run_id: 'run-1' })
    assert.equal((await bridge(legacyCommand({ operation: 'prepare', session_id: 'forged' }))).status, 400)
    assert.equal((await bridge(legacyCommand({ operation: 'prepare', action: 'create', payload: {}, junk: 'x'.repeat(20_001) }))).status, 400)
    assert.equal((await bridge(legacyCommand('not json'))).status, 400)
  } finally {
    await close(server)
  }
})

test('list_strategy_plugins 只读返回脱敏目录投影，默认仅已启用，支持 include_disabled', async () => {
  const { server, seen } = mockSidecar()
  const address = await listen(server)
  try {
    const tools = createStrategyTools(address, 'fixture-token')
    assert.deepEqual(tools.map((t) => t.name), [
      'read_strategy_records',
      'list_strategy_plugins',
      'manage_strategy',
    ])
    const list = tools.find((t) => t.name === 'list_strategy_plugins')!
    assert.equal((list.parameters as any).properties.include_disabled.type, 'boolean')
    assert.deepEqual((list.parameters as any).required, [])
    const result: any = await list.execute({}, exec)
    assert.equal(seen.at(-1)?.method, 'GET')
    assert.equal(seen.at(-1)?.url, '/strategies/plugins')
    assert.equal(seen.at(-1)?.token, 'Bearer fixture-token')
    assert.equal(result.plugin_count, 2)
    assert.deepEqual(result.plugins.map((p: any) => p.package_id), [
      'builtin.huohuo.ma_cross',
      'demo.trend_filter',
    ])
    assert.deepEqual(Object.keys(result.plugins[1]).sort(), [
      'builtin', 'data_requirements', 'display_name', 'package_id', 'params_schema',
      'status', 'summary', 'tier', 'trust_level', 'version',
    ])
    assert.equal(result.plugins[1].data_requirements.requires_volume_verified, true)
    assert.equal(result.plugins[1].params_schema.cross_constraints[0].op, 'lt')
    const all: any = await list.execute({ include_disabled: true }, exec)
    assert.equal(all.plugin_count, 3)
    assert.ok(all.plugins.some((p: any) => p.package_id === 'demo.paused' && p.status === 'disabled'))
    await assert.rejects(list.execute({ junk: 1 }, exec), /未允许字段/)
    await assert.rejects(list.execute({ include_disabled: true, principal: 'bob' }, exec), /未允许字段/)
    assert.equal(seen.filter((r) => r.method === 'POST').length, 0)
  } finally {
    await close(server)
  }
})

test('manage_strategy 接受 plugin 引用与开放 params，legacy kind 严格约束保持不变', async () => {
  const { server, seen } = mockSidecar()
  const address = await listen(server)
  try {
    const tools = createStrategyTools(address, 'fixture-token', async () => approved)
    const manage = tools.find((t) => t.name === 'manage_strategy')!
    const payload = (manage.parameters as any).properties.payload
    assert.equal(payload.properties.plugin.type, 'object')
    assert.deepEqual(payload.properties.plugin.required, ['package_id'])
    assert.equal(payload.properties.plugin.properties.version.type, 'string')
    assert.equal(payload.properties.plugin.additionalProperties, false)
    assert.equal(payload.properties.params.additionalProperties, true)
    assert.equal(payload.properties.params.properties, undefined)
    const conditional = JSON.stringify(payload.allOf)
    assert.match(conditional, /ma_cross/)
    assert.match(conditional, /additionalProperties":false/)
    assert.match(manage.description, /list_strategy_plugins/)
    assert.match(manage.description, /\.hhstrat\.zip/)
    const result: any = await manage.execute(
      {
        action: 'create',
        payload: {
          name: '双均线趋势过滤观察',
          plugin: { package_id: 'demo.trend_filter', version: '1.2.0' },
          params: { fast_window: 5, slow_window: 20 },
          securities: [{ code: '600519', name: '贵州茅台' }],
          rationale: '趋势过滤假设',
          direction: '利好',
        },
      },
      exec,
    )
    const prepare = seen.find((r) => r.url === '/strategies/prepare')
    assert.ok(prepare)
    assert.equal(prepare.body.session_id, 'session-a')
    assert.deepEqual(prepare.body.payload.plugin, {
      package_id: 'demo.trend_filter',
      version: '1.2.0',
    })
    assert.equal(prepare.body.payload.kind, undefined)
    assert.deepEqual(prepare.body.payload.params, { fast_window: 5, slow_window: 20 })
    assert.equal(seen.at(-1)?.url, '/strategies/commit')
    assert.equal(result.run.status, 'completed')
  } finally {
    await close(server)
  }
})
