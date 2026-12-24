import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createConnection, createServer } from 'node:net'
import { acquireLock } from '../distribution/bootstrap/state.js'
import { claimProfile, type InstanceRequest } from '../distribution/profile-instance.js'

async function profile(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-launch-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const open: InstanceRequest = { open: true }
const check: InstanceRequest = { open: false }

test('同一 Profile 同时启动只放行一次，后来的命令等待原进程就绪', async (t) => {
  const dir = await profile(t)
  const calls: InstanceRequest[] = []
  const first = claimProfile(dir, open)
  const second = claimProfile(dir, open)
  const owner = await Promise.race([first, second])
  assert.equal(owner.kind, 'owner')
  t.after(owner.close)
  owner.ready(async (request) => {
    calls.push(request)
    return request.open ? 'opened' : 'running'
  })
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map((r) => r.kind).sort(), ['opened', 'owner'])
  assert.equal((await claimProfile(dir, check)).kind, 'running')
  assert.deepEqual(calls, [open, check])
  await owner.close()
  const restarted = await claimProfile(dir, open)
  assert.equal(restarted.kind, 'owner')
  await restarted.close()
})

test('长路径也按 Profile 隔离，旧请求失败不会抢占另一个实例', async (t) => {
  const dir = await profile(t)
  const a = join(dir, '火'.repeat(45), 'a')
  const b = join(dir, '火'.repeat(45), 'b')
  await Promise.all([a, b].map((d) => mkdir(d, { recursive: true })))
  const left = await claimProfile(a, open)
  const right = await claimProfile(b, open)
  assert.equal(left.kind, 'owner')
  assert.equal(right.kind, 'owner')
  t.after(left.close)
  t.after(right.close)
  left.ready(async () => {
    throw Error('synthetic secret')
  })
  right.ready(async (request) => (request.port === 12345 ? 'different' : 'opened'))
  assert.deepEqual(await claimProfile(a, open), { kind: 'failed' })
  assert.deepEqual(await claimProfile(b, { ...open, port: 12345 }), { kind: 'different' })
  assert.deepEqual(await claimProfile(b, open), { kind: 'opened' })
})

test('旧版本仍持有业务锁时不能启动第二套服务，锁不被覆盖', async (t) => {
  const dir = await profile(t)
  const path = join(dir, 'huohuo-data', 'runtime-owner.lock')
  const unlock = await acquireLock(path)
  t.after(unlock)
  const before = await readFile(path, 'utf8')
  assert.equal((await claimProfile(dir, open)).kind, 'unavailable')
  assert.equal(await readFile(path, 'utf8'), before)
  await unlock()
  const owner = await claimProfile(dir, open)
  assert.equal(owner.kind, 'owner')
  await owner.close()
})

test('不能使用伪造或损坏的启动锁，也不删除未知文件', async (t) => {
  const dir = await profile(t)
  const path = join(dir, '.huohuo-launch.lock')
  await writeFile(path, 'unrecognized')
  assert.equal((await claimProfile(dir, open)).kind, 'unavailable')
  assert.equal(await readFile(path, 'utf8'), 'unrecognized')
})

test(
  '不能移除仍由其他监听者使用的同名套接字，即使有已失效的启动锁',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await mkdtemp('/tmp/hh-socket-')
    t.after(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, '.huohuo-open.sock')
    const server = createServer()
    server.listen(path)
    await once(server, 'listening')
    t.after(() => {
      server.close()
    })
    const original = await lstat(path)
    const checkListener = async () => {
      const result = await claimProfile(dir, open).catch(() => ({ kind: 'unavailable' }) as const)
      if (result.kind === 'owner') await result.close()
      assert.equal(result.kind, 'unavailable')
      assert.equal((await lstat(path)).ino, original.ino)
    }
    await checkListener()
    const lock = join(dir, '.huohuo-launch.lock')
    const release = await acquireLock(lock)
    const prior = JSON.parse(await readFile(lock, 'utf8'))
    await release()
    // Preserve the real boot and path while simulating a dead PID.
    await writeFile(lock, JSON.stringify({ ...prior, pid: 2147483646 }), { mode: 0o600 })
    await checkListener()
  },
)

test(
  '本机通信只接受当前进程的命令，不能传入浏览器地址或执行其他操作',
  { skip: process.platform === 'win32' },
  async (t) => {
    const dir = await mkdtemp('/tmp/hh-request-')
    t.after(() => rm(dir, { recursive: true, force: true }))
    const owner = await claimProfile(dir, open)
    assert.equal(owner.kind, 'owner')
    t.after(owner.close)
    let opens = 0
    owner.ready(async () => {
      opens++
      return 'opened'
    })
    const path = join(dir, '.huohuo-open.sock')
    const { token: key } = JSON.parse(await readFile(join(dir, '.huohuo-launch.lock'), 'utf8'))
    assert.equal((await lstat(path)).mode & 0o077, 0)
    for (const command of [
      { key: 'bad', open: true },
      { key, open: true, url: 'https://invalid.test/' },
      { key, stop: true },
      { key, open: true, port: -1 },
    ]) {
      const client = createConnection(path)
      t.after(() => {
        client.destroy()
      })
      const response = once(client, 'data', { signal: AbortSignal.timeout(1500) })
      client.write(JSON.stringify(command) + '\n')
      assert.equal((await response)[0].toString().trim(), 'unavailable')
    }
    assert.equal(opens, 0)
    assert.equal((await claimProfile(dir, open)).kind, 'opened')
    assert.equal(opens, 1)
  },
)

test('进程意外退出后，下一次能回收旧启动锁和通信入口', async (t) => {
  const dir = await profile(t)
  const entry = new URL('../distribution/profile-instance.js', import.meta.url).href
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {claimProfile} from ${JSON.stringify(entry)}
    const owner = await claimProfile(process.argv[1], {open:false})
    process.exit(owner.kind === 'owner' ? 0 : 1)
  `,
      dir,
    ],
    { stdio: 'inherit' },
  )
  const [code] = await once(child, 'exit')
  assert.equal(code, 0)
  const next = await claimProfile(dir, open)
  assert.equal(next.kind, 'owner')
  await next.close()
})
