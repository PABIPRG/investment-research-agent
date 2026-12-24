import { test, type TestContext } from 'node:test'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, chmod, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import {
  ConnectionManager,
  connectionKey,
  readInstanceConnection,
  connectionScope,
} from '../product/dsh-plugin/connection.js'
import { createEvidenceView } from '../product/ui/evidence-host.js'
import { evidenceHref } from '../product/source-evidence.js'
import { fenceEvidenceLinks } from '../product/dsh-plugin/agent.js'
import { apply as applyProduct, installChatCapabilities } from '../product/chat/tools.js'
import { connectionHandler } from '../product/dsh-plugin/connection.js'
import { connectedTool } from '../product/chat/connection.js'
import { apply as applyPlugin } from '../product/dsh-plugin/index.js'

test('宿主接口有差异时只提醒具体方法，继续实际启动流程', async (t) => {
  const warnings: string[] = []
  t.mock.method(console, 'warn', (message: string) => warnings.push(message))
  const reachedRuntime = new Error('test runtime boundary')
  const services = {
    connection: { fetch: { register() {} } },
    workspaceRegistry: { initializeDefault() {}, list() {} },
    agentDefaultModel: { currentSelection() {} },
    llm: { resolveModelInfo() {}, prepareCall() {} },
  }
  for (const [name, missing] of [
    ['workspaceRegistry.initializeDefault', { workspaceRegistry: { list() {} } }],
    ['workspaceRegistry.list', { workspaceRegistry: { initializeDefault() {} } }],
    ['agentDefaultModel.currentSelection', { agentDefaultModel: {} }],
    ['llm.prepareCall', { llm: { resolveModelInfo() {} } }],
    ['llm.resolveModelInfo', { llm: { prepareCall() {} } }],
    ['connection.fetch.register', { connection: { fetch: {} } }],
  ] as const) {
    const ctx = {
      ...services,
      ...missing,
      get profileContext() {
        throw reachedRuntime
      },
    }
    await assert.rejects(
      applyPlugin(ctx as unknown as Parameters<typeof applyPlugin>[0]),
      (error: Error) => error === reachedRuntime,
    )
    assert.ok(warnings.pop()?.includes(name))
    assert.equal(warnings.length, 0)
  }
})

const userToken = 'user-token-123456789012345678901234'
const workerToken = 'worker-token-must-never-be-retained'
const principal = '11111111-1111-4111-8111-111111111111'
function credentials() {
  let record: any
  return {
    async readRecord() {
      return record
    },
    async modifyRecord(_key: unknown, update: (current: any) => Promise<any>) {
      record = (await update(record)) ?? record
      return record
    },
    inspect: () => record,
  }
}

test('插件只从明确选择的私有本机实例提取用户能力，不携带worker密钥', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-plugin-instance-'))
  try {
    const path = join(dir, 'instance.json')
    const config = {
      version: 1,
      host: '127.0.0.1',
      port: 18690,
      principal,
      user_token: userToken,
      worker_token: workerToken,
    }
    await writeFile(path, JSON.stringify(config), { mode: 0o600 })
    const binding = await readInstanceConnection(dir)
    assert.equal(binding.api, 'http://127.0.0.1:18690')
    assert.equal(binding.token, userToken)
    assert.ok(!JSON.stringify(binding).includes(workerToken))
    await writeFile(path, JSON.stringify({ ...config, host: 'example.org' }))
    await assert.rejects(readInstanceConnection(dir), /本机/)
    await writeFile(path, JSON.stringify(config))
    await chmod(path, 0o644)
    if (process.platform !== 'win32') await assert.rejects(readInstanceConnection(dir), /私有/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('连接先鉴权再原子保存，失败/冲突保留原连接，状态不泄露令牌', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-plugin-binding-'))
  const server = createServer((req, res) => {
    assert.equal(req.url, '/investment')
    res.writeHead(req.headers.authorization === `Bearer ${userToken}` ? 200 : 403, {
      'Content-Type': 'application/json',
    })
    res.end('{}')
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const store = credentials(),
    manager = new ConnectionManager(store, '/test/profiles/web/cordis.patch.yml')
  const port = (server.address() as { port: number }).port
  const path = join(dir, 'instance.json')
  const config = {
    version: 1,
    host: '127.0.0.1',
    port,
    principal,
    user_token: userToken,
    worker_token: workerToken,
  }
  try {
    assert.equal((await manager.status()).status, 'not-configured')
    await writeFile(path, JSON.stringify(config), { mode: 0o600 })
    const connected = await manager.connect(dir, 'none')
    assert.equal(connected.status, 'connected')
    assert.ok(!JSON.stringify(connected).includes(userToken))
    assert.ok(!JSON.stringify(store.inspect()).includes(workerToken))
    await assert.rejects(manager.connect(dir, 'none'), /其他窗口/)
    await writeFile(
      path,
      JSON.stringify({ ...config, user_token: 'invalid-token-12345678901234567890' }),
    )
    await assert.rejects(manager.connect(dir, connected.revision), /认证/)
    assert.equal((await manager.resolve())?.token, userToken)
    assert.equal((await manager.status()).status, 'connected')
    const disconnected = await manager.disconnect(connected.revision)
    assert.equal(disconnected.status, 'not-configured')
    assert.equal(await manager.resolve(), undefined)
    assert.ok(!JSON.stringify(store.inspect()).includes(userToken))
    assert.notEqual(connectionKey('/one/profile.yml'), connectionKey('/two/profile.yml'))
  } finally {
    await new Promise<void>((done) => server.close(() => done()))
    await rm(dir, { recursive: true, force: true })
  }
})

test('聊天工具按调用解析连接；未连接不发请求，连接切换不改写正在执行的调用', async () => {
  let binding: any,
    calls: string[] = []
  const factory = (c: any): ToolDefinition => ({
    name: 'fixture',
    description: 'test',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() {
      calls.push(c.token)
      return { ok: true }
    },
  })
  const tool = connectedTool(factory({ token: '' }), async () => binding, factory)
  assert.equal(((await tool.execute({}, {} as any)) as any).error, 'huohuo_not_connected')
  assert.deepEqual(calls, [])
  binding = { api: 'http://127.0.0.1:18690', token: userToken }
  await tool.execute({}, {} as any)
  binding = undefined
  await tool.execute({}, {} as any)
  assert.deepEqual(calls, [userToken])
})

test('实例配置拒绝可被正则隐式转换的数组，安装根目录定位受管实例', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huohuo-plugin-managed-'))
  const { mkdir } = await import('node:fs/promises')
  const dir = join(home, 'instances/default')
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'instance.json')
  const config = {
    version: 1,
    host: '127.0.0.1',
    port: 18690,
    principal,
    user_token: userToken,
    release_digest: 'a'.repeat(64),
  }
  try {
    await writeFile(path, JSON.stringify(config), { mode: 0o600 })
    const value = await readInstanceConnection(home)
    assert.equal(value.instanceDirectory, await realpath(dir))
    assert.equal(value.managedHome, await realpath(home))
    assert.equal(value.releaseDigest, config.release_digest)
    for (const patch of [{ principal: [principal] }, { user_token: [userToken] }]) {
      await writeFile(path, JSON.stringify({ ...config, ...patch }))
      await assert.rejects(readInstanceConnection(home), /有效的本机/)
    }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('原生确认等待期间切换连接，原调用与输出仍归原实例', async () => {
  let current = { api: 'http://127.0.0.1:18690', token: 'first' }
  let release!: () => void
  const confirmation = new Promise<void>((done) => {
    release = done
  })
  let enter!: () => void
  const entered = new Promise<void>((done) => {
    enter = done
  })
  const factory = (value: typeof current): ToolDefinition => ({
    name: 'fixture',
    description: 'test',
    parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] },
    async execute() {
      enter()
      await confirmation
      return { token: value.token }
    },
  })
  const tool = connectedTool(
    factory(current),
    async () => current,
    factory,
    (result, value) => ({ result, captured: value.token }),
  )
  const pending = tool.execute({}, {} as any)
  await entered
  current = { ...current, token: 'second' }
  release()
  assert.deepEqual(await pending, { result: { token: 'first' }, captured: 'first' })
  assert.deepEqual(await tool.execute({}, {} as any), {
    result: { token: 'second' },
    captured: 'second',
  })
})

test('插件证据索引与条目保留实例围栏，错误或缺少围栏不读取新实例', async (t) => {
  const id = 'a'.repeat(64),
    session = 'plugin-session'
  const scope = connectionScope({
    api: 'http://127.0.0.1:18690',
    token: userToken,
    principal,
    instanceDirectory: '/owned/one',
  })
  const fenced: any = fenceEvidenceLinks(
    { nested: [{ href: evidenceHref({ session }, id) }] },
    scope,
  )
  const href = fenced.nested[0].href
  assert.equal(new URL(href, 'http://127.0.0.1').searchParams.get('huohuoInstance'), scope)
  const stub = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      result: {
        evidence_id: id,
        status: 'ok',
        data: { items: [{ title: '留存甲' }, { title: '留存乙' }] },
      },
    }),
  )
  const view = createEvidenceView('http://127.0.0.1:18690', userToken, { huohuoInstance: scope })
  const open = (path: string) => view(new Request('http://127.0.0.1:18691' + path))
  assert.equal((await open(href.replace(scope, 'wrong'))).status, 409)
  assert.equal((await open(evidenceHref({ session }, id))).status, 409)
  assert.equal((await open(href + '&huohuoInstance=' + scope)).status, 409)
  assert.equal(stub.mock.callCount(), 0)
  const html = await (await open(href)).text()
  const links = [...html.matchAll(/href="([^"]+)"/g)]
    .map((row) => row[1].replaceAll('&amp;', '&'))
    .filter((link) => link.startsWith('/api/huohuo/source-evidence?'))
  assert.equal(links.length, 2)
  for (const link of links) {
    assert.equal(new URL(link, 'http://127.0.0.1').searchParams.get('huohuoInstance'), scope)
    assert.equal((await open(link)).status, 200)
  }
  const ordinary = createEvidenceView('http://127.0.0.1:18690', userToken)
  assert.equal((await ordinary(new Request('http://127.0.0.1:18691' + href))).status, 400)
})

test('设置接口拒绝额外URL/命令和过大输入，不向浏览器回显原始异常', async () => {
  const manager = new ConnectionManager(credentials(), '/owned/profile.yml')
  const handler = connectionHandler(manager)
  for (const input of [
    { action: 'connect', instanceDirectory: '/tmp', revision: 'none', api: 'https://example.org' },
    { action: 'run', command: 'anything' },
    ['connect'],
  ]) {
    const response = await handler(
      new Request('http://127.0.0.1/api/huohuo-dsh/connection', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    )
    assert.equal(response.status, 400)
    assert.doesNotMatch(await response.text(), /https:\/\/example/)
  }
  assert.equal(
    (
      await handler(
        new Request('http://127.0.0.1/api/huohuo-dsh/connection', {
          method: 'POST',
          body: 'x'.repeat(8193),
        }),
      )
    ).status,
    400,
  )
})

test('完整产品继续在启动时拒绝缺少连接配置，外部插件的未连接态不放宽原契约', async () => {
  const api = process.env.HUOHUO_CHAT_API,
    token = process.env.HUOHUO_USER_TOKEN
  delete process.env.HUOHUO_CHAT_API
  delete process.env.HUOHUO_USER_TOKEN
  try {
    await assert.rejects(applyProduct({} as any))
  } finally {
    if (api === undefined) delete process.env.HUOHUO_CHAT_API
    else process.env.HUOHUO_CHAT_API = api
    if (token === undefined) delete process.env.HUOHUO_USER_TOKEN
    else process.env.HUOHUO_USER_TOKEN = token
  }
})

for (const api of ['single', 'setExecutor', 'setRoot']) {
  test(`共享装配保留同一连接的委托确认及提交未知防重放状态（${api}）`, (t) =>
    checkUnknownSubmission(t, api))
}

async function checkUnknownSubmission(t: TestContext, api: string) {
  const registered = new Map<string, ToolDefinition>()
  let asked = 0,
    written = 0
  const ctx = {
    on() {},
    plugin() {},
    systemPrompt: { section() {} },
    tools: {
      register(tool: ToolDefinition) {
        registered.set(tool.name, tool)
      },
      ...(api === 'single' ? {} : { [api]() {} }),
      async execute(input: any) {
        asked++
        const result = {
          isError: false,
          value: { answers: [{ id: 'business-confirm', selected: ['确认执行'] }] },
        }
        if (api === 'single') return result
        assert.equal(input.calls.length, 1)
        return { results: [{ callId: input.calls[0].id, result }] }
      },
    },
  }
  let current = { api: 'http://127.0.0.1:18690', token: userToken }
  await installChatCapabilities(ctx as any, async () => ({ ...current }))
  const tool = registered.get('create_mandate')!
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/mandates/preflight') return Response.json({ status: 'ready' })
    written++
    throw Error('controlled lost response')
  })
  const args = {
    confirmation_id: 'confirmed-object',
    goal: '合成委托',
    scope: { entity_id: 'SEC:CN:A:600519', exchange: 'SSE', operation: 'quote_snapshot' },
    contact_note: '仅应用内',
  }
  const exec = {
    agent: { session: { id: 'chat' } },
    callId: 'one-call',
    signal: new AbortController().signal,
  } as any
  const [a, b] = await Promise.all([tool.execute(args, exec), tool.execute(args, exec)])
  assert.equal((a as any).error, 'submission_unknown')
  assert.deepEqual(a, b)
  assert.equal(asked, 1)
  assert.equal(written, 1)
  await assert.rejects(tool.execute({ ...args, goal: '另一个定义' }, exec), /不能改写/)
  current = { ...current, token: 'other-user-token-12345678901234567890' }
  await tool.execute(args, exec)
  assert.equal(written, 2)
  current = { ...current, token: userToken }
  assert.deepEqual(await tool.execute(args, exec), a)
  assert.equal(asked, 2)
  assert.equal(written, 2)
}
