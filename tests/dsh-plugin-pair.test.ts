import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { ConnectionManager, connectionScope } from '../product/dsh-plugin/connection.js'
import { connectionHandler } from '../product/dsh-plugin/connection.js'
import { createInvestmentTools } from '../product/chat/investment-tools.js'
import { createEvidenceView } from '../product/ui/evidence-host.js'

const run = promisify(execFile)

test('服务器配对、持仓工具和证据使用同一实例，重开 DSH 能恢复，断开使其他作用域的桥立即失效', async (t) => {
  try {
    await run('openssl', ['version'])
  } catch {
    t.skip('此测试机没有用于生成临时 TLS 证书的 openssl')
    return
  }
  const dir = await mkdtemp(join(tmpdir(), 'huohuo-pair-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(
    join(dir, 'openssl.cnf'),
    '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=huohuo\n[ext]\nsubjectAltName=IP:127.0.0.1\n',
  )
  await run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-config',
    join(dir, 'openssl.cnf'),
    '-keyout',
    join(dir, 'key.pem'),
    '-out',
    join(dir, 'cert.pem'),
  ])
  const key = await readFile(join(dir, 'key.pem')),
    cert = await readFile(join(dir, 'cert.pem'))
  const ca = new X509Certificate(cert).raw.toString('base64url')
  const code = randomBytes(32).toString('base64url'),
    token = randomBytes(32).toString('base64url'),
    principal = randomUUID()
  let redeemed = false,
    businessReads = 0,
    evidenceReads = 0
  const srv = createServer({ key, cert }, async (req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.url === '/pair' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      if (redeemed || JSON.parse(raw).code !== code) {
        res.writeHead(403).end()
        return
      }
      redeemed = true
      res.end(JSON.stringify({ principal, token }))
      return
    }
    if (req.headers.authorization !== 'Bearer ' + token) {
      res.writeHead(403).end()
      return
    }
    if (req.url === '/investment') {
      businessReads++
      res.end(JSON.stringify({ holdings: [{ ticker: '600519', quantity: 100 }] }))
      return
    }
    if (req.url === '/research-tools/evidence') {
      evidenceReads++
      res.writeHead(404).end('{}')
      return
    }
    res.writeHead(404).end('{}')
  })
  await new Promise<void>((done) => srv.listen(0, '127.0.0.1', done))
  t.after(() => {
    srv.closeAllConnections()
    srv.close()
  })
  const endpoint = `https://127.0.0.1:${(srv.address() as { port: number }).port}`
  const link = endpoint + '/pair#' + new URLSearchParams({ code, ca })
  let record: any
  const store = {
    async readRecord() {
      return record
    },
    async modifyRecord(_key: unknown, mutate: (r: any) => Promise<any>) {
      record = await mutate(record)
      return record
    },
  }
  const host = new ConnectionManager(store, '/profile'),
    agent = new ConnectionManager(store, '/profile')
  t.after(() => {
    host.dispose()
    agent.dispose()
  })
  const request = (pairingLink: string, revision: string) =>
    connectionHandler(host)(
      new Request('http://localhost/api/huohuo-dsh/connection', {
        method: 'POST',
        body: JSON.stringify({ action: 'pair', pairingLink, revision }),
      }),
    )
  const invalid = await request(link.replace('https:', 'http:'), 'none')
  assert.equal(invalid.status, 400)
  assert.ok(!(await invalid.text()).includes(code))
  assert.equal(redeemed, false)
  const wrongHost = await request(link.replace('127.0.0.1', 'localhost'), 'none')
  assert.equal(wrongHost.status, 400)
  assert.equal(redeemed, false)
  const stale = await request(link, 'stale')
  assert.equal(stale.status, 409)
  assert.equal(redeemed, false)
  const status = await (await request(link, 'none')).json()
  assert.equal(status.status, 'connected')
  assert.equal(status.endpoint, endpoint)
  assert.equal(status.canOpen, false)
  assert.ok(!JSON.stringify(status).includes(token))
  assert.ok(!JSON.stringify(record).includes(code))
  const before = await host.resolve(),
    remote = await agent.resolve()
  assert.ok(before && remote)
  assert.notEqual(before.token, remote.token)
  assert.notEqual(remote.token, token)
  assert.equal(connectionScope(before), connectionScope(remote))
  assert.equal((await agent.resolve())?.api, remote.api)
  const failedPair = await request(link, status.revision)
  assert.equal(failedPair.status, 400)
  assert.equal((await host.status()).status, 'connected')
  const tool = createInvestmentTools(remote.api, remote.token).find(
    (t) => t.name === 'read_investment_facts',
  )!
  const facts: any = await tool.execute({}, {
    signal: new AbortController().signal,
    agent: { session: { id: 'synthetic' } },
    callId: 'fixture',
  } as any)
  assert.equal(facts.data.holdings[0].quantity, 100)
  assert.ok(businessReads >= 3)
  const view = createEvidenceView(remote.api, remote.token, {
    huohuoInstance: connectionScope(remote),
  })
  const url = new URL('/api/huohuo/source-evidence', 'http://localhost')
  url.search = new URLSearchParams({
    session: 'fixture',
    id: 'a'.repeat(64),
    huohuoInstance: 'wrong',
  }).toString()
  assert.equal((await view(new Request(url))).status, 409)
  assert.equal(evidenceReads, 0)
  url.searchParams.set('huohuoInstance', connectionScope(remote))
  assert.equal((await view(new Request(url))).status, 404)
  assert.equal(evidenceReads, 1)
  await host.disconnect(status.revision)
  assert.equal(
    (
      await fetch(remote.api + '/investment', {
        headers: { authorization: 'Bearer ' + remote.token },
      })
    ).status,
    403,
  )
  assert.equal(await agent.resolve(), undefined)
  assert.ok(!JSON.stringify(record).includes(token))
})
