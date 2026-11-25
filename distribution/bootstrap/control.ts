import { createServer, request as httpRequest } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { atomicJSON, isLockOwnerDead } from './state.js'

const execute = promisify(execFile)
export async function openBrowser(url: string): Promise<void> {
  if (process.platform === 'darwin') await execute('/usr/bin/open', [url], { timeout: 5000 })
  else if (process.platform === 'linux') await execute('xdg-open', [url], { timeout: 5000 })
  else if (process.platform === 'win32') {
    const address = new URL(url)
    if (address.protocol !== 'http:' || address.hostname !== '127.0.0.1' || address.username || address.password) throw new Error('浏览器入口不是本机认证地址')
    await execute(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', address.href], { timeout: 5000, windowsHide: true })
  } else throw new Error('此平台尚未验证浏览器打开；使用本机私密终端入口')
}

interface ControlBinding { format: 1; home: string; releaseDigest: string; port: number; token: string; runOwner: string }
export interface StartLinks { web: string; pairing?: string }
export async function startControl(home: string, releaseDigest: string, actions: { open: () => Promise<void>; stop: () => void; links?: (pairing: boolean) => StartLinks; revoke?: () => Promise<void> }) {
  const owner = JSON.parse(await readFile(join(home, 'state/default-run.lock'), 'utf8'))
  if (owner.pid !== process.pid || !owner.token) throw new Error('未持有本实例运行锁，不能建立控制入口')
  const token = randomBytes(32).toString('base64url')
  const server = createServer(async (req, res) => {
    const supplied = Buffer.from(req.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${token}`)
    if (req.method !== 'POST' || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) { res.writeHead(403).end(); return }
    try {
      if ((req.url === '/links' || req.url === '/web') && actions.links) {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ home, releaseDigest, links: actions.links(req.url === '/links') }))
        return
      }
      if (req.url === '/unpair-all' && actions.revoke) await actions.revoke()
      else if (req.url === '/open') await actions.open()
      else if (req.url !== '/stop' && req.url !== '/status') { res.writeHead(404).end(); return }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ home, releaseDigest, status: req.url === '/open' ? 'open-requested' : req.url === '/stop' ? 'stopping' : 'running' }))
      if (req.url === '/stop') actions.stop()
    } catch { res.writeHead(503).end(JSON.stringify({ error: '无法打开浏览器；服务保留，使用当前终端的私密入口' })) }
  })
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => done()) })
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw new Error('无法建立本机控制入口') }
  const binding: ControlBinding = { format: 1, home, releaseDigest, port: address.port, token, runOwner: owner.token }
  const path = join(home, 'state/default-control.json')
  try { await atomicJSON(path, binding) } catch (error) { server.close(); throw error }
  return async () => {
    await new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()))
    const current = JSON.parse(await readFile(path, 'utf8'))
    if (current.token === token) await rm(path)
  }
}

/** The existing owner acts on its own children. This never sends a signal to a PID from disk. */
async function requestControl(home: string, releaseDigest: string, command: 'open' | 'stop' | 'status' | 'unpair-all' | 'links' | 'web'): Promise<{ links?: StartLinks } | undefined> {
  let binding: ControlBinding
  try { binding = JSON.parse(await readFile(join(home, 'state/default-control.json'), 'utf8')) }
  catch (e: any) { if (e.code === 'ENOENT') return; throw new Error('本机运行记录无法核验') }
  if (binding.format !== 1 || binding.home !== home || !/^[A-Za-z0-9_-]{43}$/.test(binding.token)
    || typeof binding.runOwner !== 'string' || !/^[a-f0-9-]{36}$/.test(binding.runOwner)
    || !Number.isInteger(binding.port) || binding.port < 1024 || binding.port > 65535) throw new Error('本机运行绑定无效；未操作任何进程')
  // After an abrupt shutdown the old port may already belong to another process.
  // Wait for the current run-lock owner to publish its own control binding.
  const lockPath = join(home, 'state/default-run.lock')
  let owner
  try { owner = JSON.parse(await readFile(lockPath, 'utf8')) }
  catch (error: any) { if (error.code === 'ENOENT') return; throw error }
  if (owner.token !== binding.runOwner || await isLockOwnerDead(lockPath, binding.runOwner)) return
  if (binding.releaseDigest !== releaseDigest) throw new Error('本机运行绑定与当前发行不符')
  try { return await new Promise<{ links?: StartLinks }>((done, fail) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: binding.port, path: `/${command}`, method: 'POST',
      headers: { Authorization: `Bearer ${binding.token}`, Connection: 'close' }, timeout: 3000 }, res => {
      let body = ''
      res.on('data', chunk => { body += chunk; if (body.length > 8192) req.destroy(new Error('本机控制响应超限')) })
      res.once('end', () => {
        try {
          const result = JSON.parse(body)
          if (res.statusCode !== 200 || result.home !== home || result.releaseDigest !== releaseDigest) throw new Error()
          if ((command === 'links' || command === 'web') && typeof result.links?.web !== 'string') throw new Error()
          done(result)
        } catch { fail(new Error('本机控制身份或响应未通过；未接管进程')) }
      })
    })
    req.once('timeout', () => req.destroy(new Error('本机控制入口无响应；请运行 doctor 核对原终端')))
    req.once('error', fail); req.end()
  }) } catch (error: any) {
    if (error.code === 'ECONNREFUSED' && await isLockOwnerDead(join(home, 'state/default-run.lock'), binding.runOwner)) return
    throw error
  }
}
export async function control(home: string, releaseDigest: string, command: 'open' | 'stop' | 'status' | 'unpair-all'): Promise<boolean> {
  return Boolean(await requestControl(home, releaseDigest, command))
}

export async function currentLinks(home: string, releaseDigest: string) {
  return (await requestControl(home, releaseDigest, 'links'))?.links
}

export async function openCurrentWeb(home: string, releaseDigest: string) {
  const web = (await requestControl(home, releaseDigest, 'web'))?.links?.web
  if (!web) return false
  const url = new URL(web)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.searchParams.get('token') || url.username || url.password) {
    throw new Error('本机网页登录地址无法核验。')
  }
  await openBrowser(web)
  return true
}
