import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { request } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { X509Certificate, randomUUID } from 'node:crypto'
import { startPairingServer } from '../distribution/pairing-server.js'
import { isLanAddress } from '../distribution/bootstrap/resident-mode.js'

test('server mode uses only private LAN interface addresses', () => {
  for (const address of ['10.0.0.8', '172.31.0.9', '192.168.1.4']) assert.ok(isLanAddress(address))
  for (const address of ['0.0.0.0', '127.0.0.1', '8.8.8.8', '172.32.2.1', 'localhost'])
    assert.equal(isLanAddress(address), false)
})

test('one-time TLS pairing keeps working after restart and forwards only device-authorized business calls', async () => {
  const home = await mkdtemp(join(tmpdir(), 'huohuo-pair-test-'))
  await mkdir(join(home, 'state'))
  const received: string[] = []
  const local = createServer((req, res) => {
    received.push(req.url + ' ' + req.headers.authorization)
    res.end(JSON.stringify({ holdings: [{ ticker: '600519', quantity: 100 }] }))
  })
  let gateway: Awaited<ReturnType<typeof startPairingServer>> | undefined
  try {
    await new Promise<void>((done, fail) => {
      local.once('error', fail)
      local.listen(0, '127.0.0.1', done)
    })
    const instance = {
      port: (local.address() as { port: number }).port,
      user_token: 'local-only',
      principal: randomUUID(),
    }
    let clock = Date.now()
    const start = (port: number) =>
      startPairingServer(home, { address: '127.0.0.1', port }, instance, () => clock)
    gateway = await start(0)
    let link = new URL(gateway.link())
    const fragment = () => new URLSearchParams(link.hash.slice(1))
    const ca = new X509Certificate(Buffer.from(fragment().get('ca')!, 'base64url')).toString()
    const call = (path: string, token?: string, code?: string) =>
      new Promise<{ status: number; body: any }>((done, fail) => {
        const req = request(
          new URL(path, link.origin),
          {
            method: code ? 'POST' : 'GET',
            ca,
            headers: {
              'content-type': 'application/json',
              ...(token ? { Authorization: 'Bearer ' + token } : {}),
            },
          },
          (res) => {
            let data = ''
            res.on('data', (part) => {
              data += part
            })
            res.on('end', () => done({ status: res.statusCode!, body: JSON.parse(data) }))
          },
        )
        req.on('error', fail)
        req.end(code && JSON.stringify({ code }))
      })
    clock += 10 * 60_000
    assert.equal((await call('/pair', undefined, fragment().get('code')!)).status, 403)
    link = new URL(gateway.link())
    const attempts = await Promise.all(
      [0, 1].map(() => call('/pair', undefined, fragment().get('code')!)),
    )
    assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 403])
    const paired = attempts.find((x) => x.status === 200)!.body
    assert.equal(paired.principal, instance.principal)
    assert.notEqual(paired.token, instance.user_token)
    assert.equal((await call('/investment')).status, 401)
    assert.equal((await call('/worker/claim', paired.token)).status, 404)
    assert.equal((await call('/investment', paired.token)).body.holdings[0].quantity, 100)
    assert.deepEqual(received, ['/investment Bearer local-only'])
    assert.ok(
      !(await readFile(join(home, 'state/paired-devices.json'), 'utf8')).includes(paired.token),
    )
    await gateway.close()
    gateway = await start(Number(link.port))
    assert.equal((await call('/investment', paired.token)).status, 200)
    assert.equal((await call('/pair', undefined, fragment().get('code')!)).status, 403)
    await gateway.revokeAll()
    assert.equal((await call('/investment', paired.token)).status, 401)
  } finally {
    await gateway?.close()
    await new Promise<void>((done) => {
      local.close(() => done())
      local.closeAllConnections()
    })
    await rm(home, { force: true, recursive: true })
  }
})
