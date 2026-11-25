import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { atomicJSON } from './bootstrap/state.js'
import { serverIdentity } from './server-identity.js'

const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const domains = new Set([
  'investment',
  'entities',
  'executions',
  'research-tools',
  'notifications',
  't-trade',
  'mandates',
  'market',
  'industry-chain',
  'personalization',
  'research-reviews',
  'strategies',
  'transfer',
  'deliverables',
])
const json = (res: ServerResponse, status: number, data: object) => {
  res
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify(data))
}
async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > limit) throw new Error('size')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/** Only the authenticated DSH device can use the product user's business API.
 * The loopback authority, worker identity and process controls never leave this host. */
export async function startPairingServer(
  home: string,
  endpoint: { address: string; port: number },
  instance: { port: number; user_token: string; principal: string },
  now = Date.now,
) {
  const { address, port } = endpoint
  const { tls, der } = await serverIdentity(home, address)
  const path = join(home, 'state/paired-devices.json')
  let grants: string[] = []
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'))
    if (
      saved.principal !== instance.principal ||
      !Array.isArray(saved.grants) ||
      !saved.grants.every((g: unknown) => typeof g === 'string' && /^[a-f0-9]{64}$/.test(g))
    )
      throw new Error('已配对设备记录无法核验。')
    grants = saved.grants
  } catch (error: any) {
    if (error.code !== 'ENOENT') throw error
  }
  let issued: { code: string; expires: number } | undefined
  let saving = false
  const server = createServer(
    { ...tls, minVersion: 'TLSv1.2', maxHeaderSize: 8192, requestTimeout: 30000 },
    async (req, res) => {
      try {
        const location = server.address()
        if (
          !location ||
          typeof location === 'string' ||
          req.headers.host !== address + ':' + location.port ||
          req.headers.origin !== undefined
        ) {
          return json(res, 403, { error: 'invalid_origin' })
        }
        if (req.url === '/pair' && req.method === 'POST') {
          if (req.headers['content-type']?.split(';')[0] !== 'application/json')
            return json(res, 415, { error: 'expected_json' })
          const { code } = JSON.parse((await readBody(req, 512)).toString())
          if (
            !issued ||
            now() >= issued.expires ||
            typeof code !== 'string' ||
            !/^[A-Za-z0-9_-]{43}$/.test(code) ||
            !timingSafeEqual(Buffer.from(code), Buffer.from(issued.code))
          )
            return json(res, 403, { error: 'pairing_expired_or_used' })
          if (saving || grants.length >= 256)
            return json(res, 409, { error: 'device_registration_unavailable' })
          issued = undefined
          saving = true
          try {
            const token = secret()
            const next = [...grants, sha(token)]
            await atomicJSON(path, { principal: instance.principal, grants: next })
            grants = next
            return json(res, 200, { principal: instance.principal, token })
          } finally {
            saving = false
          }
        }
        const auth = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '')
        if (!auth || !grants.includes(sha(auth[1])))
          return json(res, 401, { error: 'device_unauthorized' })
        const route = req.url ?? ''
        if (
          !['GET', 'POST'].includes(req.method ?? '') ||
          !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(route) ||
          !domains.has(route.split('/')[1])
        )
          return json(res, 404, { error: 'unknown_route' })
        const limit = route.startsWith('/transfer/') ? 42 * 1024 * 1024 : 12 * 1024 * 1024
        const body = req.method === 'POST' ? await readBody(req, limit) : undefined
        const stop = new AbortController()
        res.once('close', () => stop.abort())
        const upstream = await fetch('http://127.0.0.1:' + instance.port + route, {
          method: req.method,
          redirect: 'error',
          headers: {
            Authorization: 'Bearer ' + instance.user_token,
            'Content-Type': 'application/json',
          },
          body: body ? new Uint8Array(body) : undefined,
          signal: AbortSignal.any([stop.signal, AbortSignal.timeout(310000)]),
        })
        const headers: Record<string, string> = {
          'Content-Type': upstream.headers.get('content-type') || 'application/json',
          'Cache-Control': 'no-store',
        }
        for (const name of ['Content-Length', 'Content-Disposition', 'X-Content-SHA256']) {
          const value = upstream.headers.get(name)
          if (value) headers[name] = value
        }
        res.writeHead(upstream.status, headers)
        if (upstream.body) await pipeline(Readable.fromWeb(upstream.body as any), res)
        else res.end()
      } catch (error: any) {
        if (res.destroyed || res.headersSent) {
          res.destroy()
          return
        }
        json(res, error instanceof SyntaxError ? 400 : error.message === 'size' ? 413 : 502, {
          error: 'request_failed',
        })
      }
    },
  )
  server.maxConnections = 64
  server.headersTimeout = 15000
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(port, address, done)
  })
  const binding = server.address()
  if (!binding || typeof binding === 'string') throw new Error('服务器配对端口未就绪。')
  return {
    link() {
      issued = { code: secret(), expires: now() + 10 * 60_000 }
      return (
        'https://' +
        address +
        ':' +
        binding.port +
        '/pair#' +
        new URLSearchParams({ code: issued.code, ca: der })
      )
    },
    async revokeAll() {
      if (saving) throw new Error('设备授权正在保存，请重试。')
      saving = true
      issued = undefined
      try {
        await atomicJSON(path, { principal: instance.principal, grants: [] })
        grants = []
      } finally {
        saving = false
      }
    },
    close() {
      issued = undefined
      return new Promise<void>((done) => {
        server.close(() => done())
        server.closeAllConnections()
      })
    },
  }
}
