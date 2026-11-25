import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProductRequest, type ProductConnection } from '../product/ui/product-connection.js'

test('完整页面请求沿用当前连接，旧页面提交不会写入新实例，断开后拒绝', async () => {
  let selected: ProductConnection | undefined
  const writes: string[] = []
  const route = createProductRequest(async () => selected, (value) => async () => {
    writes.push(value.token)
    return Response.json({ saved: true })
  })
  const command = (scope: string) => new Request('http://localhost/api/huohuo/investment-command', {
    method: 'POST', headers: { 'X-Huohuo-Instance': scope }, body: '{}',
  })
  assert.equal((await route(command('one'))).status, 503)
  selected = { api: 'http://127.0.0.1:19321', token: 'token-one', scope: 'one' }
  assert.equal((await route(command('one'))).status, 200)
  selected = { api: 'http://127.0.0.1:19322', token: 'token-two', scope: 'two' }
  assert.equal((await route(command('one'))).status, 409)
  assert.deepEqual(writes, ['token-one'])
  assert.equal((await route(command('two'))).status, 200)
  selected = undefined
  assert.equal((await route(command('two'))).status, 503)
  assert.deepEqual(writes, ['token-one', 'token-two'])
})

test('证据新窗口通过 URL 校验实例作用域，POST 不能用 URL 绕过页面校验', async () => {
  const route = createProductRequest(
    async () => ({ api: 'http://127.0.0.1:19321', token: 'secret', scope: 'one' }),
    () => async () => new Response('owned evidence'),
  )
  assert.equal((await route(new Request('http://localhost/api/huohuo/source-evidence?huohuoInstance=one'))).status, 200)
  assert.equal((await route(new Request('http://localhost/api/huohuo/source-evidence?huohuoInstance=two'))).status, 409)
  assert.equal((await route(new Request('http://localhost/api/huohuo/investment-command?huohuoInstance=one', { method: 'POST' }))).status, 409)
})

test('插件生成的绝对证据和成果链接携带实例围栏', async () => {
  const { fenceEvidenceLinks } = await import('../product/dsh-plugin/agent.js')
  const source = {
    citations: [{ href: 'http://127.0.0.1:20489/api/huohuo/source-evidence?id=abc&session=chat' }],
    file: { download_url: '/api/huohuo/deliverables/download?id=abc', metadata_url: '/api/huohuo/deliverables/download?id=abc&part=metadata' },
  }
  const result = fenceEvidenceLinks(source, 'owned') as typeof source
  for (const href of [result.citations[0].href, result.file.download_url, result.file.metadata_url])
    assert.equal(new URL(href, 'http://localhost').searchParams.get('huohuoInstance'), 'owned')
  assert.ok(!source.file.download_url.includes('huohuoInstance'))
})
