import test from 'node:test'
import assert from 'node:assert/strict'
import { createMandateBridge } from '../product/ui/mandate-bridge.js'
import { readMandateSummaries, refreshMandate } from '../product/ui/mandates/read-summaries.js'
import type { MandateView } from '../product/ui/mandates/model.js'

const route = 'api/huohuo/mandate-summaries'
test('详情读取只更新匹配行，回访可补入列表外的委托，不接受错号回执', async (t) => {
  const other = item('other') as MandateView
  const current = item('current') as MandateView
  const data = { items: [other, current] }
  let response = { ...current, generation: 12 }
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url)
    return Response.json(response)
  })
  const signal = new AbortController().signal
  const updated = await refreshMandate(data, 'current', signal)
  assert.equal(updated.items[0], other)
  assert.equal(updated.items[1].generation, 12)
  assert.equal(data.items[1], current)
  assert.deepEqual(calls, ['api/huohuo/mandate-summary?id=current'])
  assert.deepEqual(
    (await refreshMandate({ items: [other] }, 'current', signal)).items,
    updated.items,
  )
  response = { ...other, generation: 13 }
  await assert.rejects(refreshMandate(data, 'current', signal), SyntaxError)
})
test('明确不存在时移除失效行，临时失败和失去访问权限交给原有读取反馈处理', async (t) => {
  const data = { items: [item('one'), item('two')] as MandateView[] }
  const signal = new AbortController().signal
  let status = 404
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }))
  assert.deepEqual((await refreshMandate(data, 'one', signal)).items, [data.items[1]])
  for (status of [403, 503]) await assert.rejects(refreshMandate(data, 'one', signal), { status })
})
const item = (id: string) => ({ mandate: { mandate_id: id } })
test('委托列表逐页取齐，允许一页全被后台过滤，保留第一份同号摘要和接口顺序', async (t) => {
  const paths: string[] = []
  const pages = [
    { items: [item('first')], next_cursor: 'page_2-2' },
    { items: [], next_cursor: 'page3' },
    { items: [item('first'), item('last')], next_cursor: null },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    paths.push(url)
    return Response.json(pages.shift())
  })
  const data = await readMandateSummaries(new AbortController().signal)
  assert.deepEqual(data.items, [item('first'), item('last')])
  assert.deepEqual(paths, [route, route + '?after=page_2-2', route + '?after=page3'])
})

test('委托摘要分页有误、游标重复或第二页请求失败时不发布不完整列表', async (t) => {
  let response: () => Response
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    url === route ? Response.json({ items: [item('first')], next_cursor: 'more' }) : response(),
  )
  for (response of [
    () => Response.json({ items: [], next_cursor: 'more' }),
    () => Response.json({ items: [], next_cursor: 'bad cursor' }),
    () => Response.json({ items: {} }),
    () => new Response(null, { status: 503 }),
  ])
    await assert.rejects(readMandateSummaries(new AbortController().signal))
})

test('刷新或切换页面中断后不再继续读下一页', async (t) => {
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    controller.abort()
    return Response.json({ items: [item('first')], next_cursor: 'next' })
  })
  await assert.rejects(readMandateSummaries(controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('摘要分页沿用认证和固定路径，只传服务返回的游标', async (t) => {
  const go = createMandateBridge('http://127.0.0.1:18586', 'local-fixture')
  const fetch = t.mock.method(globalThis, 'fetch', async (input: URL, options: RequestInit) => {
    assert.equal(input.pathname, '/mandates/summaries/after/next_page-2')
    assert.equal(input.search, '')
    assert.equal(new Headers(options.headers).get('Authorization'), 'Bearer local-fixture')
    return Response.json({ items: [], next_cursor: null })
  })
  const get = (query: string) => go(new Request('http://localhost/' + route + '?' + query))
  assert.equal((await get('after=next_page-2')).status, 200)
  for (const q of [
    'after=',
    'after=one&after=two',
    'keyword=foo',
    'after=a&name=foo',
    'after=bad%20cursor',
  ])
    assert.equal((await get(q)).status, 400)
  assert.equal(fetch.mock.callCount(), 1)
})
