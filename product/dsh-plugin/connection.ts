import { open, lstat, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join, resolve, dirname, basename } from 'node:path'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import {
  credentialKey,
  type CredentialProvider,
  type CredentialRecord,
} from '@deepseek-ai/dsh-credentials'
import type { ChatConnection } from '../chat/connection.js'
import { isRemoteGrant, openRemoteBridge, redeemPairing, type RemoteGrant } from './remote.js'
import { readResidentMode } from '../../distribution/bootstrap/resident-mode.js'
import { control, openCurrentWeb } from '../../distribution/bootstrap/control.js'

type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>
export interface Binding extends ChatConnection {
  principal: string
  instanceDirectory?: string
  serverEndpoint?: string
  serverIdentity?: string
  managedHome?: string
  releaseDigest?: string
}
export interface ConnectionStatus {
  configured: boolean
  revision: string
  status: 'not-configured' | 'connected' | 'unavailable' | 'unauthorized'
  instanceDirectory?: string
  endpoint?: string
  canOpen?: boolean
  scope?: string
}
const tokenPattern = /^[A-Za-z0-9_-]{16,256}$/
const principalPattern = /^[a-f0-9-]{36}$/i
export class ConnectionError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
  ) {
    super(message)
  }
}
export function connectionKey(profileDocument: string) {
  return credentialKey(
    'huohuo-dsh',
    'profile-' + createHash('sha256').update(profileDocument).digest('hex').slice(0, 24),
  )
}
function validApi(api: unknown): api is string {
  if (typeof api !== 'string') return false
  try {
    const u = new URL(api)
    return (
      u.protocol === 'http:' &&
      u.hostname === '127.0.0.1' &&
      !u.username &&
      !u.password &&
      u.pathname === '/' &&
      !u.search &&
      !u.hash &&
      Number(u.port) >= 1024 &&
      Number(u.port) <= 65535
    )
  } catch {
    return false
  }
}
async function privateJSON(path: string): Promise<any> {
  const before = await lstat(path)
  if (!before.isFile() || before.isSymbolicLink() || before.size > 64 * 1024)
    throw new ConnectionError('实例配置不是有效的私有文件。')
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await file.stat()
    if (
      info.ino !== before.ino ||
      info.size > 64 * 1024 ||
      (process.platform !== 'win32' &&
        ((info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()))
    )
      throw new ConnectionError('实例配置必须是当前用户的私有文件。')
    const buffer = Buffer.alloc(64 * 1024 + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 64 * 1024) throw new ConnectionError('实例配置文件过大。')
    return JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'))
  } finally {
    await file.close()
  }
}
/** Only an explicit owner settings action may read this fixed local configuration file. */
export async function readInstanceConnection(input: string): Promise<Binding> {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096)
    throw new ConnectionError('请选择火火安装或实例目录。')
  const path = input.startsWith('~/') ? join(homedir(), input.slice(2)) : input
  if (!isAbsolute(path)) throw new ConnectionError('请填写火火安装或实例目录的绝对路径。')
  let directory = await realpath(resolve(path)),
    config: any
  try {
    config = await privateJSON(join(directory, 'instance.json'))
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
    directory = await realpath(join(directory, 'instances/default'))
    config = await privateJSON(join(directory, 'instance.json'))
  }
  if (
    config.version !== 1 ||
    config.host !== '127.0.0.1' ||
    !Number.isInteger(config.port) ||
    !validApi(`http://127.0.0.1:${config.port}`) ||
    typeof config.principal !== 'string' ||
    !principalPattern.test(config.principal) ||
    typeof config.user_token !== 'string' ||
    !tokenPattern.test(config.user_token)
  )
    throw new ConnectionError('所选目录不是有效的本机火火实例。')
  const managed =
    basename(directory) === 'default' &&
    basename(dirname(directory)) === 'instances' &&
    typeof config.release_digest === 'string' &&
    /^[a-f0-9]{64}$/.test(config.release_digest)
  return {
    api: `http://127.0.0.1:${config.port}`,
    token: config.user_token,
    principal: config.principal,
    instanceDirectory: directory,
    ...(managed
      ? { managedHome: dirname(dirname(directory)), releaseDigest: config.release_digest }
      : {}),
  }
}
function payload(record: CredentialRecord | undefined): Record<string, unknown> {
  const value = record?.kind === 'grant' ? record.payload : undefined
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function revision(record: CredentialRecord | undefined): string {
  const value = payload(record).revision
  return typeof value === 'string' ? value : 'none'
}
function binding(record: CredentialRecord | undefined): Binding | undefined {
  const p = payload(record),
    b = p.binding as Binding | undefined
  if (!b) return undefined
  if (
    p.version !== 1 ||
    typeof b !== 'object' ||
    !validApi(b.api) ||
    typeof b.token !== 'string' ||
    !tokenPattern.test(b.token) ||
    typeof b.principal !== 'string' ||
    !principalPattern.test(b.principal) ||
    typeof b.instanceDirectory !== 'string' ||
    !isAbsolute(b.instanceDirectory)
  )
    throw new ConnectionError('火火连接记录无法核验，请重新连接。')
  const managed = b.managedHome !== undefined || b.releaseDigest !== undefined
  if (
    managed &&
    (typeof b.managedHome !== 'string' ||
      !isAbsolute(b.managedHome) ||
      typeof b.releaseDigest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(b.releaseDigest) ||
      b.instanceDirectory !== join(b.managedHome, 'instances/default'))
  )
    throw new ConnectionError('受管连接记录无效，请重新连接。')
  return {
    api: b.api,
    token: b.token,
    principal: b.principal,
    instanceDirectory: b.instanceDirectory,
    ...(managed ? { managedHome: b.managedHome, releaseDigest: b.releaseDigest } : {}),
  }
}
async function probe(value: Binding): Promise<'connected' | 'unavailable' | 'unauthorized'> {
  try {
    const response = await fetch(new URL('/investment', value.api), {
      headers: { Authorization: `Bearer ${value.token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    })
    await response.body?.cancel()
    return response.ok
      ? 'connected'
      : [401, 403].includes(response.status)
        ? 'unauthorized'
        : 'unavailable'
  } catch {
    return 'unavailable'
  }
}
export class ConnectionManager {
  private key: ReturnType<typeof connectionKey>
  private bridge?: { revision: string; ready: ReturnType<typeof openRemoteBridge> }
  private closed = false
  constructor(
    private store: Store,
    profileDocument: string,
  ) {
    this.key = connectionKey(profileDocument)
  }
  private retireBridge() {
    const previous = this.bridge
    this.bridge = undefined
    if (previous)
      void previous.ready.then(
        (value) => value.close(),
        () => {},
      )
  }
  dispose() {
    this.closed = true
    this.retireBridge()
  }
  private async resolveRecord(record: CredentialRecord | undefined): Promise<Binding | undefined> {
    if (this.closed) throw new ConnectionError('火火插件已关闭。')
    const saved = payload(record),
      current = revision(record)
    if (this.bridge?.revision !== current) this.retireBridge()
    if (saved.version !== 2) return binding(record)
    const grant = saved.remote
    if (!isRemoteGrant(grant)) throw new ConnectionError('服务器连接记录无效，请重新配对。')
    if (!this.bridge) {
      const ready = openRemoteBridge(
        grant,
        async () => !this.closed && revision(await this.store.readRecord(this.key)) === current,
      )
      this.bridge = { revision: current, ready }
      void ready.catch(() => {
        if (this.bridge?.ready === ready) this.bridge = undefined
      })
    }
    const local = await this.bridge.ready
    return {
      api: local.api,
      token: local.token,
      principal: grant.principal,
      serverEndpoint: grant.endpoint,
      serverIdentity: createHash('sha256')
        .update(grant.endpoint + '\0' + grant.ca)
        .digest('hex'),
    }
  }
  async resolve(): Promise<Binding | undefined> {
    return this.resolveRecord(await this.store.readRecord(this.key))
  }
  async status(): Promise<ConnectionStatus> {
    const record = await this.store.readRecord(this.key),
      value = await this.resolveRecord(record)
    return value
      ? {
          configured: true,
          scope: connectionScope(value),
          revision: revision(record),
          status: await probe(value),
          instanceDirectory: value.instanceDirectory,
          endpoint: value.serverEndpoint ?? value.api,
          canOpen: Boolean(value.managedHome && value.releaseDigest),
        }
      : { configured: false, revision: revision(record), status: 'not-configured' }
  }
  async connect(directory: string, expected: string): Promise<ConnectionStatus> {
    const value = await readInstanceConnection(directory),
      status = await probe(value)
    if (status !== 'connected')
      throw new ConnectionError(
        status === 'unauthorized'
          ? '火火认证失败，原连接保持不变。请确认所选实例与正在运行的进程一致。'
          : '火火暂时无法连接，原连接保持不变。请先启动所选实例，再重试。',
        503,
      )
    await this.replace(expected, value)
    return this.status()
  }
  async pair(input: unknown, expected: string): Promise<ConnectionStatus> {
    // Serialize redemption with other profile changes so a stale tab cannot consume a one-time code.
    await this.store.modifyRecord(this.key, async (current) => {
      if (typeof expected !== 'string' || revision(current) !== expected)
        throw new ConnectionError('其他窗口已修改连接，请刷新后再操作。', 409)
      let remote: RemoteGrant
      try {
        remote = await redeemPairing(input)
        const temporary = await openRemoteBridge(remote, async () => true)
        try {
          if (
            (await probe({
              api: temporary.api,
              token: temporary.token,
              principal: remote.principal,
            })) !== 'connected'
          )
            throw Error('配对后业务连接不可用。')
        } finally {
          temporary.close()
        }
      } catch {
        throw new ConnectionError(
          '未能配对。请检查服务器是否可达，并从服务器复制新的完整配对链接重试。',
        )
      }
      return { kind: 'grant', payload: { version: 2, revision: randomUUID(), remote } }
    })
    return this.status()
  }
  private async replace(expected: string, value?: Binding) {
    await this.store.modifyRecord(this.key, async (current) => {
      if (typeof expected !== 'string' || revision(current) !== expected)
        throw new ConnectionError('其他窗口已修改连接，请刷新后再操作。', 409)
      return {
        kind: 'grant',
        payload: { version: 1, revision: randomUUID(), ...(value ? { binding: value } : {}) },
      }
    })
  }
  async disconnect(expected: string) {
    await this.replace(expected)
    return this.status()
  }
  async openProduct() {
    const value = await this.resolve()
    if (value?.managedHome && value.releaseDigest) {
      const opened = await readResidentMode(value.managedHome)
        ? await openCurrentWeb(value.managedHome, value.releaseDigest)
        : await control(value.managedHome, value.releaseDigest, 'open')
      if (opened) return { status: 'open-requested' }
    }
    throw new ConnectionError(
      '此实例没有可核验的受管打开入口，请使用火火原来的启动命令打开完整页面。',
      503,
    )
  }
}

/** Public identity fence, never a credential. Old links cannot silently follow a new instance. */
export function connectionScope(value: Binding) {
  return createHash('sha256')
    .update(value.principal + '\0' + (value.serverIdentity ?? value.instanceDirectory))
    .digest('hex')
    .slice(0, 24)
}

// Historical standalone pairing handler; excluded from the single-plugin artifact.
export function connectionHandler(manager: ConnectionManager) {
  return async (request: Request) => {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    try {
      if (request.method === 'GET') return Response.json(await manager.status(), { headers })
      if (Number(request.headers.get('content-length') ?? 0) > 8192)
        throw new ConnectionError('连接请求过大。')
      const raw = await request.text()
      if (Buffer.byteLength(raw) > 8192) throw new ConnectionError('连接请求过大。')
      const input = JSON.parse(raw)
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new ConnectionError('连接参数无效。')
      const keys = Object.keys(input).sort().join(',')
      let result
      if (input.action === 'connect' && keys === 'action,instanceDirectory,revision')
        result = await manager.connect(input.instanceDirectory, input.revision)
      else if (input.action === 'pair' && keys === 'action,pairingLink,revision')
        result = await manager.pair(input.pairingLink, input.revision)
      else if (input.action === 'disconnect' && keys === 'action,revision')
        result = await manager.disconnect(input.revision)
      else if (input.action === 'open' && keys === 'action') result = await manager.openProduct()
      else throw new ConnectionError('不支持此连接操作。')
      return Response.json(result, { headers })
    } catch (error) {
      return Response.json(
        {
          error:
            error instanceof ConnectionError
              ? error.message
              : '连接配置无法核验，请检查实例目录；原连接保持不变。',
        },
        { status: error instanceof ConnectionError ? error.statusCode : 400, headers },
      )
    }
  }
}
