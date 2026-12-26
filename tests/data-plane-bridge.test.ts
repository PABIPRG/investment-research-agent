import test from 'node:test'
import assert from 'node:assert/strict'
import { createDataSourceBridge, dataSourcePaths } from '../product/ui/data-sources/bridge.js'
import { createDataSourceTools } from '../product/chat/data-source-tools.js'
import { revisionResult } from '../product/source-revisions.js'

const exec = { agent: { session: { id: 'session-a' } }, callId: 'call-a', signal: new AbortController().signal } as any
const selected = { answers: [{ id: 'business-confirm', selected: ['确认执行'] }] }
const providerFixture = {
  provider_id: 'tushare_pro',
  connection_id: 'tushare_pro', adapter_id: 'tushare_pro', revision: 3,
  config_schema: [{key:'token', secret:true}],
  coverage: [{market:'CN', capability:'daily_ohlcv',upstream:'tushare',test_state:'allow',sample:'600519 七天',sample_id:'sample-1'}],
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
    return Response.json({ connections: [providerFixture], providers: [providerFixture], cache_stats: { total_bars: 2, symbols: 1, breakdown: [] }, supported_kinds: ['builtin'] })
  if (target.endsWith('/data-plane/connections'))
    return Response.json({result: {status:'verified', count:4, token:'LEAK-TOP'}, connections:[providerFixture]})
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
        { error: 'UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION', code: 'UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION', detail: '当前版本暂不支持 mcp 类型数据源', details: { provider_kind: 'mcp' } },
        { status: 400 },
      )
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    const response = await bridge(postCommand({ operation: 'register_custom', spec: { provider_kind: 'mcp' } }))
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

test('按旧版行情核对使用记录，页面与对话分别校验权限，模型只见核实过的索引', async t => {
  const sent: any[] = []
  t.mock.method(globalThis, 'fetch', async (url: any, init?: RequestInit) => {
    assert.ok(String(url).endsWith('/data-plane/agreements'))
    sent.push(JSON.parse(String(init?.body)))
    return Response.json({ total: 1, used: 1, possible: 0, incomplete: false, page: 1, more: false,
      key: 'DO-NOT-FORWARD', items: [{ kind: 'mandate', id: 'MND_1', status: 'used',
        name: 'DO-NOT-FORWARD', roles: ['filter'], versions: ['1111111111111111'],
        version_count: 1, last_used: '2025-01-03T12:00:00Z',
        reference_json: 'DO-NOT-FORWARD', quote: 'DO-NOT-FORWARD' }] })
  })
  const criteria = { market: 'CN', symbol: '600519', trade_date: '2025-01-02',
    field: 'volume', source_version: '1111111111111111' }
  const query = { ...criteria, view: 'revision', provider_id: 'baostock' }
  const read = createDataSourceTools('http://127.0.0.1:18610', 'test').find(t=>t.name==='read_data_sources')!
  const response = await read.execute(query, exec) as any
  assert.equal(response.data.items[0].id, 'MND_1')
  assert.deepEqual(response.data.items[0].roles, ['filter'])
  assert.doesNotMatch(JSON.stringify(response), /DO-NOT-FORWARD/)
  assert.deepEqual(sent[0], { ...criteria, action: 'revision_chat', connection_id: 'baostock' })
  const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
  const command = { ...criteria, action: 'revision', connection_id: 'baostock' }
  const send = (args: any) => bridge(postCommand({operation:'agreement', command:args},
    {'Content-Type':'application/json',cookie:'test-user'}))
  assert.equal((await send(command)).status,200)
  assert.deepEqual(sent[1], command)
  for (const extra of [{action: 'revision_chat'},{principal: 'other'},{session_id: 'foreign'}])
    assert.equal((await send({...command,...extra})).status,400)
  for (const patch of [{symbol:'600519,000001'},{trade_date:undefined},{action:'revision'},
    {operation_id:'other'},{field:'private'},{source_version:'1111'}])
    await assert.rejects(async () => read.execute({...query,...patch},exec))
  assert.equal(sent.length,2)
})

test('更正查询拒绝残缺计数和无效版本，读取失败只提示重试', async t => {
  const item = { id:'tool-1',kind:'tool',last_used:'2025-01-03T09:00:00Z',status:'used',
    roles:['filter'],name:'仅本机',versions:['1111111111111111'],version_count:1 }
  const data = {items:[item],used:1,possible:0,total:1,page:1,more:false,incomplete:false}
  assert.equal(revisionResult(data,1,true).items[0].name,'仅本机')
  assert.equal(revisionResult(data,1).items[0].name,undefined)
  for (const bad of [{items:[]},{used:-1},{page:2},{total:2},{possible:undefined},{more:true},
    {items:[{...item,status:'unknown'}]},{items:[{...item,roles:['secret']}]},
    {items:[{...item,versions:['private data']}]}])
    assert.throws(()=>revisionResult({...data,...bad},1))
  t.mock.method(globalThis,'fetch',async () => {throw Error('disconnected')})
  const bridge=createDataSourceBridge('http://127.0.0.1:18610','test')
  const res=await bridge(postCommand({operation:'agreement',command:{action:'revision'}},
    {'Content-Type':'application/json',cookie:'test-user'}))
  assert.equal(res.status,503)
  assert.match(await res.text(),/读取失败，请重试/)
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
      'adapter_id','capabilities','configured','connection_id','coverage','dependencies','display_name','enabled',
      'health','limits','priority','provider_id','provider_kind','revision','secret_saved','tier','tier_label',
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

test('一次确认多个来源，拒绝重复、混用或不存在的来源，保留单项解除', async () => {
  const previous = globalThis.fetch
  const writes: any[] = []
  const prompts: string[] = []
  let accept = false
  try {
    globalThis.fetch = async (url: any, init: any) => {
      if (init?.body) {
        writes.push(JSON.parse(String(init.body)))
        return route(url)
      }
      return Response.json({
        upstreams: [{ upstream: 'sina', revision: 5, enabled: true },
          { upstream: 'tencent', revision: 0, enabled: true }, { upstream: 'tushare', revision: 4, enabled: false }],
        connections: [{ ...providerFixture, display_name: '新浪/腾讯公开行情',
          coverage: [{ upstream: 'sina' }, { upstream: 'tencent' }] }],
      })
    }
    const tool = createDataSourceTools('http://127.0.0.1:18610', 'test', async (q: any[]) => {
      prompts.push(q[0].question)
      return accept ? selected : { answers: [] }
    }).find(t => t.name === 'manage_data_sources')!
    const args = { action: 'upstream', enabled: false, upstreams: ['sina', 'tencent'] }
    for (const upstreams of [[], ['sina'], ['sina', 'sina']]) {
      await assert.rejects(tool.execute({ ...args, upstreams }, exec), /列表参数无效/)
    }
    for (const invalid of [{ upstreams: ['sina', 'none'] }, { upstream: 'tushare' },
      { enabled: true }, { upstreams: ['sina', 'tushare'] }]) {
      assert.equal((await tool.execute({ ...args, ...invalid }, exec) as any).ok, false)
    }
    assert.equal(prompts.length, 0)
    await tool.execute(args, exec)
    assert.equal(writes.length, 0)
    assert.match(prompts[0], /屏蔽.*新浪.*腾讯/)
    assert.equal(prompts[0].match(/新浪\/腾讯公开行情/g)?.length, 1)
    accept = true
    await tool.execute(args, exec)
    assert.equal(writes.length, 1)
    const { request_id, ...command } = writes[0]
    assert.ok(request_id)
    assert.deepEqual(command, { action: 'upstream', enabled: false, upstreams: [
      { upstream: 'sina', expected_revision: 5 }, { upstream: 'tencent', expected_revision: 0 },
    ] })
    await tool.execute({ action: 'upstream', upstream: 'tushare', enabled: true }, { ...exec, callId: 'release' })
    assert.equal(writes[1].expected_revision, 4)
    assert.equal(writes[1].upstream, 'tushare')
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
    assert.match(body.request_id,/^chat:/)
    assert.deepEqual(body, { action:'update', expected_revision:3, connection_id:'tushare_pro', enabled:true,
      priority:10, request_id:body.request_id })
    assert.match(questions[0].question, /Tushare Pro BYOK/)
    assert.match(questions[0].question, /停用 → 启用/)
    assert.match(questions[0].question, /15 → 10/)
    body = undefined
    const cleared = (await manage.execute({ action: 'clear_config', provider_id: 'tushare_pro' }, exec)) as any
    assert.equal(cleared.ok, true)
    assert.deepEqual(body, {action:'update', expected_revision:3, connection_id:'tushare_pro',
      config:{clear:true},request_id:body.request_id})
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

test('检测使用当前样本，取消时没有外部请求，确认后只返回脱敏结果', async () => {
  const previous = globalThis.fetch
  const calls: any[] = []
  try {
    globalThis.fetch = async (url: any, init: any) => {
      if(String(url).endsWith('/data-plane/providers')) return Response.json({
        connections:[{...providerFixture, enabled:true, health:{last_error_message:'LEAK-TOP'}}],
      })
      calls.push(JSON.parse(init.body))
      return route(url)
    }
    const args = { action:'test_connection', provider_id:'tushare_pro', market:'CN', capability:'daily_ohlcv' }
    const tool = (ask?:any) => createDataSourceTools('http://127.0.0.1:18610', 'test',ask)
      .find(t => t.name === 'manage_data_sources')!
    assert.equal((await tool().execute(args,exec) as any).ok,false)
    assert.equal((await tool(async()=>({cancelled:true})).execute(args,exec) as any).saved,false)
    assert.equal(calls.length,0)
    const result = await tool(async (questions:any[])=>{
      assert.match(questions[0].question,/600519 七天/)
      return selected
    }).execute(args,exec) as any
    assert.equal(result.data.result.status,'verified')
    assert.equal(result.data.result.count,4)
    assert.equal(calls.length,1)
    assert.equal(calls[0].sample_id,'sample-1')
    assert.equal(calls[0].expected_revision,3)
    assert.doesNotMatch(JSON.stringify(result),/LEAK-TOP|public_config|sample-1/)
  } finally { globalThis.fetch = previous }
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
test('来源约定桥使用浏览器认证上下文，不让页面传入主体或会话', async () => {
  const prev = globalThis.fetch
  const bodies: any[] = []
  try {
    globalThis.fetch = async (url, init) => {
      assert.ok(String(url).endsWith('/data-plane/agreements'))
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ ok: true })
    }
    const bridge = createDataSourceBridge('http://127.0.0.1:18610', 'test')
    const post = (command: any, cookie = 'private-one') => bridge(postCommand(
      {operation:'agreement',command},{'Content-Type':'application/json', Cookie:cookie}))
    for(const key of ['principal','session_id','recipient','config','url'])
      assert.equal((await post({action:'commit',[key]:'x'})).status,400)
    assert.equal((await post({action:'drop'})).status,400)
    for(const [action,cookie] of [['inventory','private-one'],['preview','private-one'],
        ['commit','private-one'],['result','private-two']]) assert.equal((await post({action},cookie)).status,200)
    assert.equal(bodies.length,4)
    assert.deepEqual(bodies[0],{action:'inventory'})
    assert.match(bodies[1].session_id,/^ui-source:[0-9a-f]{64}$/)
    assert.equal(bodies[1].session_id,bodies[2].session_id)
    assert.notEqual(bodies[2].session_id,bodies[3].session_id)
    assert.equal((await post({action:'commit'},'')).status,401)
    assert.equal(bodies.length,4)
    assert.doesNotMatch(JSON.stringify(bodies),/private-/)
  }finally{globalThis.fetch=prev}
})

const leak = { secret:'NEVER-SEND',basis:'NEVER-SEND',url:'NEVER-SEND' }
const primary={connection_id:'conn-A',upstream:'sina',revision:3}
const choice={key:'CN/quote_snapshot/a_share/none',primary}
const spec={...choice,market:'CN',capability:'quote_snapshot',required:true,
  primary:{...primary,name:'行情甲',...leak}, options:[{...primary,name:'行情甲',available:true,...leak}],...leak}
const target={key:'mandate/one',version:'v1',name:'到价提醒',kind:'mandate',state:'tracking',
  status:'ready',needs:[spec],detail:{subject:'600519',...leak},actions:['scheduled'],...leak}
const approval={operation_id:'src_'+'1'.repeat(32),plan_digest:'a'.repeat(64),
  expires_at:1999999999,request:{...leak},signature:'NEVER-SEND'}
const result={...approval,status:'committed',operation:'bind',items:[{target:target.key,
  name:target.name,action:'bind',agreement_version:1,...leak}],...leak}
const bridgeTools=(ask?:any)=>createDataSourceTools('http://127.0.0.1:18610','test',ask)
test('聊天可读脱敏约定、按确认版本保存，响应丢失按原操作查询，不重复提交',async()=>{
  const prev=globalThis.fetch
  const bodies:any[]=[],asks:any[]=[]
  try {
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(String(init?.body))
      bodies.push(body)
      if(body.action==='inventory')return Response.json({targets:[target],...leak})
      if(body.action==='preview')return Response.json({plan:{operation:'bind',target:target.key,
        name:target.name,prior:[],bindings:[spec],agreement_version:1,actions:target.actions},confirmation:approval})
      if(body.action==='commit')throw Error('response lost')
      return Response.json(result)
    }
    const [read,manage]=bridgeTools(async(q:any[])=>{asks.push(q[0].question);return selected})
    const inventory:any=await read.execute({view:'agreements'},exec)
    assert.equal(inventory.data.targets[0].needs[0].options[0].connection_id,'conn-A')
    const args={action:'bind',target:target.key,bindings:[choice]}
    await assert.rejects(manage.execute({...args,bindings:[{...choice,primary:{...primary,token:'x'}}]},exec),/未允许字段/)
    const saved:any=await manage.execute(args,exec)
    assert.equal(saved.data.status,'committed')
    assert.equal(saved.data.items[0].agreement_version,1)
    assert.deepEqual(bodies.map(b=>b.action),['inventory','inventory','preview','commit','result'])
    const session_id=bodies[2].session_id
    assert.match(session_id,/^chat-source:[a-f0-9]{64}$/)
    assert.deepEqual(bodies[2],{...args,action:'preview',operation:'bind',session_id,version:'v1'})
    assert.deepEqual(bodies[3],{action:'commit',session_id,confirmation:approval})
    assert.deepEqual(bodies[4],{action:'result',session_id,operation_id:approval.operation_id,plan_digest:approval.plan_digest})
    assert.match(asks[0],/到价提醒.*行情甲/s)
    const query={view:'result',operation_id:approval.operation_id,plan_digest:approval.plan_digest}
    const receipt=await read.execute(query,{...exec,callId:'next'})
    assert.equal(bodies.at(-1).session_id,session_id)
    await read.execute(query,{...exec,agent:{session:{id:'other'}}})
    assert.notEqual(bodies.at(-1).session_id,session_id)
    assert.doesNotMatch(JSON.stringify({asks,inventory,saved,receipt}),/NEVER-SEND|signature|secret/)
  }finally{globalThis.fetch=prev}
})

test('聊天移除要求完整选择、逐项确认高风险操作和最终确认，取消全程无写入',async()=>{
  const prev=globalThis.fetch
  const cleanup={strategy_positions:1,strategy_signals:2,shadow_equity:3,shadows:1,
    strategy_backtests:4,evolution_previews:5,gene_archive:6,events_ledger:7,...leak}
  const first={...target,allowed:['end'],confirmations:{end:'NEVER-SEND'}}
  const second={...first,key:'strategy/s',name:'模拟甲',kind:'strategy',allowed:['delete'],
    confirmations:{delete:'NEVER-SEND'},cleanup,detail:{shadow:true}}
  const impact={connection_id:'conn-A',name:'行情甲',removable:true,version:'impact',revision:3,
    items:[first,second],routes:[],history:[],counts:{shadow:1},...leak}
  const choices=[{target:target.key,action:'end'},{target:second.key,action:'delete'}]
  const args={action:'remove',provider_id:'conn-A',choices}
  let commits=0
  try{
    globalThis.fetch=async(_url,init)=>{
      const body=JSON.parse(String(init?.body))
      if(body.action==='impact')return Response.json(impact)
      if(body.action==='preview'){
        assert.deepEqual(body.choices,choices.map(c=>({...c,ack:'NEVER-SEND',version:'v1'})))
        return Response.json({plan:{operation:'remove',name:'行情甲',routes:[],items:impact.items.map((t,i)=>({
          ...t,target:t.key,action:choices[i].action,bindings:[]}))},confirmation:approval})
      }
      commits++
      return Response.json({...result,operation:'remove',removed:true})
    }
    const [read,manage]=bridgeTools(async()=>selected)
    const view:any=await read.execute({view:'impact',provider_id:'conn-A'},exec)
    assert.equal(view.data.items[1].cleanup.strategy_backtests,4)
    assert.doesNotMatch(JSON.stringify(view),/NEVER-SEND|confirmations/)
    await assert.rejects(manage.execute({...args,choices:[{...choices[0],ack:'forged'}]},exec),/未允许字段/)
    for(const bad of [[],choices.slice(0,1),[choices[0],choices[0]]])
      assert.equal((await manage.execute({...args,choices:bad},exec) as any).ok,false)
    for(let stop=1;stop<=4;stop++){
      const questions:string[]=[]
      const [,tool]=bridgeTools(async(q:any[])=>{
        questions.push(...q.map(item=>item.question))
        return {answers:q.map((item,i)=>({id:item.id,selected:[item.options[i+1===stop?1:0].label]}))}
      })
      const out:any=await tool.execute(args,exec)
      if(stop<4)assert.equal(out.saved,false)
      else assert.equal(out.data.removed,true)
      assert.equal(commits,stop<4?0:1)
      assert.match(questions[0],/结束委托.*到价提醒/s)
      assert.equal(questions.length,3)
      assert.match(questions[1],/删除策略.*模拟甲.*4 项关联回测/s)
      assert.match(questions[2],/行情甲.*到价提醒.*模拟甲/s)
      assert.doesNotMatch(JSON.stringify({questions,out}),/NEVER-SEND/)
    }
  }finally{globalThis.fetch=prev}
})

test('对话授权只预览点名的实际来源，取消不写入，同意后用原预览提交', async () => {
  const prev = globalThis.fetch
  const bodies: any[] = []
  const asks: string[] = []
  const args = {action:'grant_chat', provider_id:'akshare', market:'CN', capability:'daily_ohlcv', upstream:'sina'}
  try {
    globalThis.fetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      if(body.action==='preview') return Response.json({plan:{
        ...body, name:'公开行情', grants:[{...body, rights:{model:'allow', session:'allow',evidence:'allow'}}]
      }, confirmation:approval})
      return Response.json({...result,operation:'grant_chat',items:[{action:'grant_chat',target:'akshare',name:'公开行情'}]})
    }
    const [, manage] = bridgeTools(async(q:any[]) => {
      asks.push(q[0].question)
      return asks.length === 1 ? {cancelled:true} : selected
    })
    const fields = (manage.parameters as any).properties
    assert.ok(fields.action.enum.includes('grant_chat'))
    assert.ok(!fields.choices.items.properties.action.enum.includes('grant_chat'))
    assert.equal((await manage.execute(args,exec) as any).saved, false)
    assert.equal((await manage.execute(args,exec) as any).data.status, 'committed')
    assert.deepEqual(bodies.map(b => b.action),['preview','preview','commit'])
    assert.equal(bodies[0].upstream, 'sina')
    assert.equal(bodies[1].upstream, 'sina')
    assert.deepEqual(bodies[2].confirmation,approval)
    assert.match(asks[0],/新浪/)
    assert.doesNotMatch(asks[0],/东方财富|NEVER-SEND/)
  } finally { globalThis.fetch = prev }
})
