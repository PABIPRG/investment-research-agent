import { open, rename, unlink, readFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { windowsProcessIdentity, windowsBootIdentity, windowsUserIdentity } from '../windows.js'

const execute = promisify(execFile)
const lockUser = () => process.platform === 'win32' ? windowsUserIdentity() : Promise.resolve(process.getuid?.())
let boot: Promise<string | undefined> | undefined
function bootIdentity() {
  boot ??= (async () => {
    if (process.platform === 'linux') return (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim()
    if (process.platform === 'darwin') return (await execute('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid'])).stdout.trim()
    if (process.platform === 'win32') return windowsBootIdentity()
  })().catch(() => undefined)
  return boot
}
async function processIdentity(pid: number): Promise<string | null> {
  if (process.platform === 'win32') return windowsProcessIdentity(pid)
  if (!Number.isSafeInteger(pid) || pid <= 0 || !['darwin', 'linux'].includes(process.platform)) throw new Error('进程启动身份探针不支持或无效')
  try {
    const { stdout } = await execute('ps', ['-p', String(pid), '-o', 'lstart=,uid='], { timeout: 2000 })
    if (!stdout.trim()) throw new Error('进程启动身份探针返回空值')
    return stdout.trim().replace(/\s+/g, ' ')
  } catch (e: any) {
    if (e.code === 1 && !String(e.stdout ?? '').trim()) {
      try { process.kill(pid, 0) } catch (signalError: any) { if (signalError.code === 'ESRCH') return null }
    }
    throw new Error('进程启动身份无法核验；未回收锁')
  }
}

export async function isLockOwnerDead(path: string, token?: string): Promise<boolean> {
  try {
    const previous = JSON.parse(await readFile(path, 'utf8'))
    const currentBoot = await bootIdentity()
    const previousBoot = previous.boot
    const bootPattern = process.platform === 'win32' ? /^[1-9]\d{15,18}$/ : /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
    const rebooted = currentBoot && typeof previousBoot === 'string' && bootPattern.test(previousBoot) && previousBoot !== currentBoot
    return previous.format === 1 && previous.path === path && previous.uid === await lockUser()
      && typeof previous.processStart === 'string' && !!previous.processStart
      && typeof previous.token === 'string' && /^[a-f0-9-]{36}$/.test(previous.token)
      && (token === undefined || previous.token === token) && Number.isSafeInteger(previous.pid)
      && (Boolean(rebooted) || await processIdentity(previous.pid) === null)
  } catch { return false }
}

export async function atomicJSON(path: string, value: unknown): Promise<void> {
  const pending = `${path}.${randomUUID()}.tmp`
  const file = await open(pending, 'wx', 0o600)
  try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync() }
  catch (error) { await unlink(pending).catch(() => {}); throw error }
  finally { await file.close() }
  try {
    await rename(pending, path)
    // Windows does not expose POSIX directory fsync. The file is synced before
    // the same-volume rename; never treat an unsupported directory open as failure.
    if (process.platform !== 'win32') {
      const directory = await open(dirname(path), 'r')
      try { await directory.sync() } finally { await directory.close() }
    }
  } finally { await unlink(pending).catch(() => {}) }
}

export async function acquireLock(path: string): Promise<() => Promise<void>> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  let lock
  try { lock = await open(path, 'wx', 0o600) }
  catch (cause: any) {
    if (cause.code !== 'EEXIST') throw cause
    let recovery
    try {
      recovery = await open(path + '.reconcile', 'wx', 0o600)
      const previous = JSON.parse(await readFile(path, 'utf8'))
      if (!await isLockOwnerDead(path, previous.token)) throw new Error('锁归属未确认或进程仍存在')
      // Serialized reconciliation: archive only a proven dead managed owner, never signal its PID.
      await rename(path, `${path}.stale-${randomUUID()}`)
      lock = await open(path, 'wx', 0o600)
    } catch { throw new Error('安装或实例锁已存在；不能仅凭 PID 或超时接管。请用 doctor 核对本机进程与锁归属。', { cause }) }
    finally { if (recovery) { await recovery.close(); await unlink(path + '.reconcile') } }
  }
  const token = randomUUID()
  try {
    const processStart = await processIdentity(process.pid)
    if (!processStart) throw new Error('当前进程启动身份未知')
    await lock.writeFile(JSON.stringify({ format: 1, path, uid: await lockUser(), pid: process.pid, processStart, boot: await bootIdentity(), startedAt: new Date().toISOString(), token }))
    await lock.sync()
  } catch (error) { await lock.close(); await unlink(path); throw error }
  return async () => {
    await lock.close()
    try {
      const current = JSON.parse(await readFile(path, 'utf8'))
      if (current.token === token) await unlink(path)
    } catch (e: any) { if (e.code !== 'ENOENT') throw e }
  }
}

export async function withLock<T>(path: string, action: () => Promise<T>): Promise<T> {
  const release = await acquireLock(path)
  try { return await action() } finally { await release() }
}
