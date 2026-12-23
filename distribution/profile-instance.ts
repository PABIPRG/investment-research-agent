import { createHash } from 'node:crypto'
import { chmod, lstat, readFile, realpath, unlink } from 'node:fs/promises'
import { createConnection, createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { acquireLock, isLockOwnerDead } from './bootstrap/state.js'

export type InstanceRequest = { open: boolean; port?: number; startedAt?: number }
const replies = ['running', 'opening', 'opened', 'different', 'failed', 'unavailable'] as const
type Reply = (typeof replies)[number]
export type InstanceHandler = (request: InstanceRequest) => Promise<Reply>
type Owner = {
  kind: 'owner'
  ready: (handler: InstanceHandler) => void
  close: () => Promise<void>
}
type Claim = Owner | { kind: Reply }

const windows = process.platform === 'win32'
const timeoutMs = 20_000

// Give a useful message for an explicitly occupied local port. DSH still
// owns the real bind, including any races after this check.
export async function fixedLoopbackPortBusy(port?: number, host = '127.0.0.1') {
  if (!port || !Number.isInteger(port) || port < 0 || port > 65535) return false
  if (host !== '127.0.0.1' && host !== '::1') return false
  return new Promise<boolean>((resolve) => {
    const server = createServer((socket) => socket.destroy())
    server.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'EADDRINUSE'))
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(false)))
  })
}

// Keep Unix paths below sockaddr_un.sun_path even for long, non-ASCII DSH_HOME paths.
// The lock, not a guess about which process listens on a Web port, identifies the owner.
function endpoint(dir: string, key: string) {
  if (windows) return '\\\\.\\pipe\\huohuo-' + createHash('sha256').update(key).digest('hex')
  const path = join(dir, '.huohuo-open.sock')
  if (Buffer.byteLength(path) < 100) return path
  const id = createHash('sha256').update(dir).digest('hex').slice(0, 32)
  return '/tmp/huohuo-' + process.getuid!() + '-' + id + '.sock'
}

async function socketInfo(path: string) {
  const info = await lstat(path)
  if (!info.isSocket() || info.uid !== process.getuid!()) throw Error('无法确认本机火火通信入口。')
  return info
}

// A dead lock does not prove that the socket at this name is still the same
// one. Only unlink a refused, user-owned endpoint that has not been replaced.
async function reclaimSocket(path: string) {
  const old = await socketInfo(path)
  const refused = await new Promise<boolean>((resolve) => {
    const probe = createConnection(path)
    probe.once('connect', () => probe.destroy())
    probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code === 'ECONNREFUSED'))
    probe.once('close', () => resolve(false))
    probe.setTimeout(1000, () => probe.destroy())
  })
  const current = await socketInfo(path)
  if (!refused || old.ino !== current.ino || old.dev !== current.dev)
    throw Error('本机通信入口仍在使用。')
  await unlink(path)
}

// One bounded line per connection. Named pipes need an explicit message boundary
// because they do not have the Unix socket's independent write-side shutdown.
function readMessage(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let message = ''
    const timeout = setTimeout(() => socket.destroy(), timeoutMs)
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      message += chunk
      if (message.length > 128) return socket.destroy()
      if (message.includes('\n')) {
        socket.pause()
        if (message.indexOf('\n') !== message.length - 1) return socket.destroy()
        resolve(message.slice(0, -1))
      }
    })
    socket.once('error', reject)
    socket.once('close', () => {
      clearTimeout(timeout)
      reject(Error('本机通信中断。'))
    })
  })
}

async function ask(path: string, key: string, request: InstanceRequest): Promise<Reply> {
  if (!windows) {
    const info = await socketInfo(path)
    if (info.mode & 0o077) throw Error('本机通信入口权限无效。')
  }
  const socket = createConnection(path)
  const response = readMessage(socket)
  socket.once('connect', () => socket.write(JSON.stringify({ key, ...request }) + '\n'))
  try {
    const reply = await response
    return replies.find((value) => value === reply) ?? 'unavailable'
  } finally {
    socket.destroy()
  }
}

async function existing(dir: string, lock: string, request: InstanceRequest): Promise<Claim> {
  // A concurrent winner may still be writing the exclusive lock or binding the pipe.
  // Only retry before connecting. Never replay a potentially completed browser handoff.
  const until = Date.now() + 3000
  do {
    try {
      const raw = await readFile(lock, 'utf8')
      if (raw) {
        const owner = JSON.parse(raw)
        if (owner.format !== 1 || owner.path !== lock || !/^[a-f0-9-]{36}$/.test(owner.token))
          return { kind: 'unavailable' }
        return { kind: await ask(endpoint(dir, owner.token), owner.token, request) }
      }
    } catch (error: any) {
      if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) break
    }
    await delay(40)
  } while (Date.now() < until)
  return { kind: 'unavailable' }
}

async function serve(path: string, key: string, release: () => Promise<void>): Promise<Owner> {
  let ready!: (handler?: InstanceHandler) => void
  const pending = new Promise<InstanceHandler | undefined>((resolve) => {
    ready = resolve
  })
  const clients = new Set<Socket>()
  const server = createServer((socket) => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
    const reply = (value: Reply) => {
      if (!socket.destroyed) socket.end(value + '\n', () => socket.destroy())
    }
    void readMessage(socket)
      .then(async (message) => {
        const command = JSON.parse(message)
        const { open, port, startedAt } = command
        if (
          command.key !== key ||
          typeof open !== 'boolean' ||
          (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535)) ||
          (startedAt !== undefined && !Number.isFinite(startedAt)) ||
          Object.keys(command).some(
            (field) => !['key', 'open', 'port', 'startedAt'].includes(field),
          )
        )
          return reply('unavailable')
        const handle = await pending
        if (!handle || socket.destroyed) return
        const result = await handle({
          open,
          ...(port !== undefined && { port }),
          ...(startedAt !== undefined && { startedAt }),
        })
        reply(result)
      })
      .catch(() => reply('failed'))
  })
  server.maxConnections = 16
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(path, resolve)
    })
    if (!windows) await chmod(path, 0o600)
  } catch (error) {
    server.close()
    throw error
  }
  return {
    kind: 'owner',
    ready,
    async close() {
      ready()
      for (const client of clients) client.destroy()
      await new Promise<void>((done) => server.close(() => done()))
      await release()
    },
  }
}

/** The Web gate and the existing business runtime lock have separate lifetimes. */
export async function claimProfile(profile: string, request: InstanceRequest): Promise<Claim> {
  const dir = await realpath(profile)
  const lock = join(dir, '.huohuo-launch.lock')
  const previous = await lstat(lock).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (previous) {
    if (
      !previous.isFile() ||
      (!windows && (previous.uid !== process.getuid!() || previous.mode & 0o077))
    )
      return { kind: 'unavailable' }
    if (!(await isLockOwnerDead(lock))) return existing(dir, lock, request)
  }
  let release
  try {
    release = await acquireLock(lock)
  } catch (error: any) {
    if (error.cause?.code !== 'EEXIST') throw error
    return existing(dir, lock, request)
  }
  try {
    // A pre-upgrade DSH has no reopen listener. Leave its data and browser alone.
    const runtime = join(dir, 'huohuo-data', 'runtime-owner.lock')
    try {
      await lstat(runtime)
      if (!(await isLockOwnerDead(runtime))) {
        await release()
        return { kind: 'unavailable' }
      }
    } catch (error: any) {
      if (error.code !== 'ENOENT') throw error
    }
    const owner = JSON.parse(await readFile(lock, 'utf8'))
    const path = endpoint(dir, owner.token)
    // Only reclaim after the lock manager has confirmed a dead managed process.
    // An unrelated listener (or a regular file) at the same name is never ours.
    if (previous && !windows) {
      try {
        await reclaimSocket(path)
      } catch (error: any) {
        if (error.code !== 'ENOENT') throw error
      }
    }
    return await serve(path, owner.token, release)
  } catch (error) {
    await release()
    throw error
  }
}
