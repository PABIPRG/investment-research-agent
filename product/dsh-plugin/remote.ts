import { X509Certificate, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { request as httpsRequest, type RequestOptions } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { type AddressInfo } from 'node:net'

export interface RemoteGrant {
  endpoint: string
  ca: string
  token: string
  principal: string
}
const secret = /^[A-Za-z0-9_-]{43}$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function pinnedOptions(endpoint: string, ca: string): RequestOptions {
  const url = new URL(endpoint)
  if (url.protocol !== 'https:' || url.origin !== endpoint || !/^[a-z0-9.-]+$/i.test(url.hostname))
    throw Error('服务器地址无效。')
  if (!/^[A-Za-z0-9_-]{100,6000}$/.test(ca)) throw Error('服务器证书无效。')
  const cert = new X509Certificate(Buffer.from(ca, 'base64url'))
  if (cert.raw.toString('base64url') !== ca) throw Error('服务器证书无效。')
  return {
    agent: false,
    ca: cert.toString(),
    minVersion: 'TLSv1.2',
    rejectUnauthorized: true,
    checkServerIdentity(host, peer) {
      return (
        checkServerIdentity(host, peer) ??
        (peer.raw?.equals(cert.raw) ? undefined : Error('服务器证书已变更。'))
      )
    },
  }
}

export function isRemoteGrant(value: unknown): value is RemoteGrant {
  if (!value || typeof value !== 'object') return false
  const b = value as RemoteGrant
  if (
    typeof b.endpoint !== 'string' ||
    typeof b.ca !== 'string' ||
    typeof b.token !== 'string' ||
    !secret.test(b.token) ||
    typeof b.principal !== 'string' ||
    !uuid.test(b.principal)
  )
    return false
  try {
    pinnedOptions(b.endpoint, b.ca)
    return true
  } catch {
    return false
  }
}

/** The URL fragment stays on the client. Only the one-use code is sent to /pair over pinned TLS. */
export async function redeemPairing(input: unknown): Promise<RemoteGrant> {
  if (typeof input !== 'string' || input.length > 7500) throw Error('配对链接无效。')
  const url = new URL(input.trim())
  const params = new URLSearchParams(url.hash.slice(1))
  const endpoint = url.origin,
    code = params.get('code'),
    ca = params.get('ca')
  if (
    url.pathname !== '/pair' ||
    url.search ||
    url.username ||
    url.password ||
    !code ||
    !secret.test(code) ||
    !ca ||
    params.size !== 2 ||
    !input.trim().startsWith(endpoint + '/pair#')
  )
    throw Error('配对链接无效。')
  const options = pinnedOptions(endpoint, ca)
  const data = JSON.stringify({ code })
  const payload = await new Promise<unknown>((resolve, reject) => {
    const req = httpsRequest(
      new URL('/pair', endpoint),
      {
        ...options,
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
        signal: AbortSignal.timeout(10000),
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) throw Error('配对失败。')
          let size = 0
          const chunks: Buffer[] = []
          for await (const chunk of res) {
            size += chunk.length
            if (size > 4096) throw Error('配对响应过大。')
            chunks.push(chunk)
          }
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
        } catch (err) {
          res.destroy()
          reject(err)
        }
      },
    )
    req.on('error', reject)
    req.end(data)
  })
  const result = payload as Partial<RemoteGrant> | null
  const grant = { endpoint, ca, principal: result?.principal, token: result?.token }
  if (!isRemoteGrant(grant)) throw Error('服务器返回的配对信息无效。')
  return grant
}

/** Reuse existing tools and evidence readers without exposing the paired credential on loopback. */
export async function openRemoteBridge(grant: RemoteGrant, active: () => Promise<boolean>) {
  const options = pinnedOptions(grant.endpoint, grant.ca)
  const localToken = randomBytes(32).toString('base64url')
  const server = createServer(async (req, res) => {
    try {
      const address = server.address() as AddressInfo | null
      if (
        !address ||
        req.headers.host !== `127.0.0.1:${address.port}` ||
        req.headers.origin ||
        req.headers.authorization !== `Bearer ${localToken}` ||
        !(await active())
      ) {
        res.writeHead(403).end()
        return
      }
      const path = req.url ?? ''
      if (
        (req.method !== 'GET' && req.method !== 'POST') ||
        !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) ||
        path === '/pair'
      ) {
        res.writeHead(400).end()
        return
      }
      const headers: Record<string, string> = {
        authorization: `Bearer ${grant.token}`,
        'content-type': 'application/json',
      }
      if (req.headers['content-length']) headers['content-length'] = req.headers['content-length']
      const upstream = httpsRequest(
        new URL(path, grant.endpoint),
        { ...options, method: req.method, headers },
        (result) => {
          if (result.statusCode && result.statusCode >= 300 && result.statusCode < 400) {
            result.destroy()
            res.writeHead(502).end()
            return
          }
          const responseHeaders: Record<string, string> = {
            'content-type': result.headers['content-type'] ?? 'application/json',
            'cache-control': 'no-store',
          }
          for (const name of ['content-length', 'content-disposition', 'x-content-sha256']) {
            const value = result.headers[name]
            if (typeof value === 'string') responseHeaders[name] = value
          }
          res.writeHead(result.statusCode ?? 502, responseHeaders)
          result.on('error', () => res.destroy())
          result.pipe(res)
        },
      )
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
      req.on('error', () => upstream.destroy())
      res.on('close', () => upstream.destroy())
      req.pipe(upstream)
    } catch {
      if (!res.headersSent) res.writeHead(503)
      res.end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.unref()
  return {
    api: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token: localToken,
    close() {
      server.close()
    },
  }
}
