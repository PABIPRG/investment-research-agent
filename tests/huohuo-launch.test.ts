import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claimProfile } from '../distribution/profile-instance.js'
import * as launch from '../product/dsh-plugin/launch.js'

const root = 'http://127.0.0.1:53196/'
const entry = root + '?token=synthetic-local-browser-credential'

test('首次指定已占用的本机端口时提示解决办法并释放启动锁', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-port-'))
  const busy = createServer()
  const ctx = new Context()
  t.after(async () => {
    busy.close()
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  busy.listen(0, '127.0.0.1')
  await once(busy, 'listening')
  const address = busy.address()
  assert.ok(address && typeof address !== 'string')
  const errors: string[] = []
  const exits: number[] = []
  t.mock.method(console, 'error', (message: string) => errors.push(message))
  ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([]))
  ctx.provide('profileContext', { name: 'huohuo', dir })
  ctx.provide('webStartup', { openBrowser: false, port: address.port })
  ctx.provide('workspaceRegistry', {})
  ctx.provide('appExit', (code: number) => exits.push(code))
  ctx.provide('appReady', { onReady: () => () => {} })
  await ctx.plugin(launch)
  assert.deepEqual(exits, [2])
  assert.match(errors.join(' '), new RegExp(`${address.port} 已被占用.*dsh huohuo.*--port`))
  assert.equal(ctx.get('huohuoLaunch'), undefined)
  assert.equal(busy.listening, true)
  const retry = await claimProfile(dir, { open: false })
  assert.equal(retry.kind, 'owner')
  await retry.close()
})

test('真实 Cordis 在放行后才提供 Web 服务，后续命令能核对当前端口', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hh-cordis-'))
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    await rm(dir, { recursive: true, force: true })
  })
  let ready!: () => void
  ctx.provide('launchEnvironment', createLaunchEnvironmentSnapshot([]))
  ctx.provide('profileContext', { name: 'huohuo', dir })
  ctx.provide('webStartup', { openBrowser: true })
  ctx.provide('workspaceRegistry', {})
  ctx.provide('appExit', () => assert.fail('首个命令不能退出'))
  ctx.provide('appReady', {
    onReady(cb: () => void) {
      ready = cb
      return () => {}
    },
  })
  await ctx.plugin(launch)
  assert.equal(ctx.get('huohuoLaunch').defaultPort, 0)
  // Services from sibling plugins require injection. Root-provided test values
  // would silently allow undeclared reads in the launch plugin.
  const services = ctx.plugin({
    name: 'web-test',
    apply(host) {
      host.provide('webServer', { port: 53196 })
      host.provide('connection', {})
      host.provide('webApp', {})
    },
  })
  await services
  ready()
  // The first DSH will already open the browser for commands that overlapped
  // its startup. A later command must make a new attempt, even after failure.
  assert.equal((await claimProfile(dir, { open: true, startedAt: 1 })).kind, 'opening')
  assert.equal(
    (await claimProfile(dir, { open: true, port: 53197, startedAt: 1 })).kind,
    'different',
  )
  assert.equal((await claimProfile(dir, { open: true, startedAt: Date.now() + 1 })).kind, 'failed')
  assert.equal((await claimProfile(dir, { open: false, port: 53196 })).kind, 'running')
  assert.equal((await claimProfile(dir, { open: false, port: 53197 })).kind, 'different')
  await services.dispose()
  assert.equal((await claimProfile(dir, { open: false })).kind, 'unavailable')
})
function fixture(origin = root, login = entry) {
  const opened: string[] = []
  const ctx = {
    connection: { authenticatedUrl: () => login },
    webServer: { port: 53196, getOrigin: () => root },
    webApp: { getAdvertisedUrl: () => origin },
  } as unknown as Context
  const reopen = launch.reopenHomepage(ctx, async (url) => {
    opened.push(url)
  })
  return { opened, reopen, ctx }
}

test('只有独立 huohuo 默认让系统分配端口，旧 Web 和自定义 Profile 直接放行', async () => {
  const patch = await readFile('packages/dsh-plugin/cordis.patch.yml', 'utf8')
  assert.match(patch, /- id: webserver\s+inject: \[webStartup, huohuoLaunch\]/)
  assert.match(patch, /port: !!js ctx.webStartup.port \?\? ctx.huohuoLaunch.defaultPort/)
  for (const name of ['web', 'custom']) {
    const calls: unknown[] = []
    await launch.apply({
      profileContext: { name },
      provide: (...args: unknown[]) => calls.push(args),
    } as unknown as Context)
    assert.deepEqual(calls, [['huohuoLaunch', { defaultPort: 3080 }]])
  }
})

test('只由在运行的本机 DSH 打开当前入口，检查状态或端口不同都不打开', async () => {
  const { opened, reopen } = fixture()
  assert.equal(await reopen({ open: false }), 'running')
  assert.equal(await reopen({ open: true, port: 53197 }), 'different')
  assert.equal(await reopen({ open: false, port: 53197 }), 'different')
  assert.deepEqual(opened, [])
  assert.equal(await reopen({ open: true, port: 0 }), 'opened')
  assert.equal(await reopen({ open: true, port: 53196 }), 'opened')
  assert.deepEqual(opened, [entry, entry])
})

test('只允许经过宿主确认的本机根路径，拒绝外站、其他端口和额外跳转参数', async () => {
  for (const url of [
    'https://example.invalid/',
    'http://127.0.0.1:53197/',
    'http://example.invalid:53196/',
    root + 'proxy/',
  ]) {
    const { opened, reopen, ctx } = fixture(url, url + '?token=synthetic-local-browser-credential')
    ctx.webServer.getOrigin = () => url
    assert.equal(await reopen({ open: true }), 'failed')
    assert.deepEqual(opened, [])
  }
  for (const url of [
    root,
    entry + '&next=other',
    entry + '#hash',
    entry.replace('127.0.0.1', 'other.invalid'),
    entry.replace('53196', '53197'),
  ]) {
    const { opened, reopen } = fixture(root, url)
    assert.equal(await reopen({ open: true }), 'failed')
    assert.deepEqual(opened, [])
  }
})

test('同时请求只唤起一次，浏览器失败后允许重试，错误中不带登录链接', async () => {
  const { ctx } = fixture()
  let n = 0
  const reopen = launch.reopenHomepage(ctx, async (url) => {
    if (++n === 1) throw Error(url)
  })
  assert.deepEqual(await Promise.all([reopen({ open: true }), reopen({ open: true })]), [
    'failed',
    'failed',
  ])
  assert.equal(n, 1)
  assert.equal(await reopen({ open: true }), 'opened')
  assert.equal(n, 2)
})
