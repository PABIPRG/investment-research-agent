import test from 'node:test'
import assert from 'node:assert/strict'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { answerEvidencePath, citationLinks, evidenceHref, evidenceRecords } from '../product/source-evidence.js'
import { createAnswerEvidence } from '../product/ui/answer-evidence-host.js'
import { createEvidenceView } from '../product/ui/evidence-host.js'
import { evidenceProvenance } from '../product/ui/evidence-provenance.js'

const id = 'a'.repeat(64)
const session = 'test-session'
const origin = 'http://127.0.0.1:3186'

test('公告委托按清单逐条定位，以留存的披露时间和巨潮原文为准', () => {
  const url = 'https://www.cninfo.com.cn/new/disclosure/detail?stockCode=688775&orgId=org1&announcementId=2'
  const published_at = '2026-07-22T15:00:00+08:00'
  const item = { announcement_id: '2', title: '更正公告', published_at, url }
  const receipt = {
    scope: { operation: 'announcements' }, evidence_id: id, source: 'cninfo',
    observed_at: '2026-07-22T08:50:00Z', values: { code: '688775', issuer: 'org1', items: [item] },
  }
  const [root, entry] = evidenceRecords(receipt)
  assert.equal(root.original, undefined)
  assert.deepEqual([entry.kind, entry.path, entry.label, entry.sourceAt, entry.collectedAt, entry.original],
    ['announcement', '/items/0', '更正公告', published_at, receipt.observed_at, url])
  assert.equal(evidenceProvenance(entry, receipt).provider, '巨潮资讯')
  assert.equal(citationLinks(receipt, { execution: 'run' })[1].original, url)
  for (const bad of ['javascript:alert(1)', 'https://other.invalid/2', url + '3']) {
    const values = { ...receipt.values, items: [{ ...item, url: bad }] }
    assert.equal(evidenceRecords({ ...receipt, values })[1].original, undefined)
  }
  assert.equal(evidenceRecords({ ...receipt, scope: { operation: 'custom' } })[1].original, undefined)
})

test('新闻、公告、行情和未知结构共享同一记录定位，不把行情提供方当成原文', () => {
  const news = { evidence_id: id, data: { items: [
    { title: '新闻一', url: 'https://example.org/news/1', published_at: '2026-01-01' },
    { title: '新闻二', url: 'https://example.org/news/2' },
  ] } }
  const links = citationLinks(news, { session }, origin, { tool_id: 'query_market', operation: 'news' })
  assert.deepEqual(JSON.parse(JSON.stringify(links)), links)
  assert.equal(links[2].label, '新闻二')
  assert.equal(links[2].href, origin + evidenceHref({ session }, id, '/items/1'))
  assert.equal(links[2].original, 'https://example.org/news/2')

  const rows = evidenceRecords({ tool_id: 'announcement_document_lookup', data: { records: [
    { 公告标题: '非年报公告', 公告链接: 'https://example.org/notice.pdf' },
  ] } })
  assert.equal(rows[1].original, 'https://example.org/notice.pdf')
  const market = evidenceRecords({ scope: { operation: 'market_quote' }, source: '报价源', values: { items: [
    { code: '000001', price: 10, source_url: 'https://example.org/', simulated: true, units: { price: 'CNY/share' } },
  ] } })
  assert.equal(market[1].provider, '报价源')
  assert.equal(market[1].original, undefined)
  assert.equal(market[1].channel, 'https://example.org/')
  assert.equal(market[1].simulated, true)
  const legacy = { values: { items: [{ code: '000001', price: 10, source: '合成' }] } }
  assert.equal(evidenceRecords(legacy)[1].kind, 'generic')
  assert.equal(evidenceRecords(legacy, { operation: 'quotes' })[1].simulated, false)
  const feedOnly = { data: { items: [{ title: '仅渠道地址', source_url: 'https://example.org/feed' }] } }
  const feedRecord = evidenceRecords(feedOnly, { operation: 'news' })[1]
  assert.equal(feedRecord.original, undefined)
  assert.equal(feedRecord.channel, 'https://example.org/feed')
  const policy = evidenceRecords({ tool_id: 'official_document_search', data: { records: [
    { 标题: '政策标题', 发布机构: '发布机关', 链接: 'https://example.org/policy/1' },
  ] } })[1]
  assert.deepEqual([policy.kind, policy.publisher, policy.original],
    ['official', '发布机关', 'https://example.org/policy/1'])
  assert.equal(evidenceRecords({ data: { '新来源/批次': [{ value: 1 }] } })[1].path, '/新来源~1批次/0')
  assert.equal(evidenceRecords({ data: { items: [{ url: 'javascript:alert(1)' }] } })[1].original, undefined)
})

test('出处页只读取同一会话的留存记录，拒绝越界位置并转义来源内容', async (t) => {
  const view = createEvidenceView('http://127.0.0.1:3187', 'private-token')
  const saved = { evidence_id: id, status: 'ok', data: { items: [
    { title: '<script>bad</script>', price: 1399 },
    { title: '另一条记录', price: 1450 },
  ] } }
  const stub = t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(String(input), 'http://127.0.0.1:3187/research-tools/evidence')
    const args = JSON.parse(String(init?.body))
    assert.equal(args.evidence_id, id)
    assert.equal(args.include_context, true)
    return args.session_id === session ? Response.json({ result: saved, context: { tool_id: 'query_market', operation: 'quotes' } }) : Response.json({}, { status: 400 })
  })
  const open = (owner: { session: string }, path = '') =>
    view(new Request(origin + evidenceHref(owner, id, path)))
  const page = await open({ session }, '/items/0')
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /1399/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /1450|private-token|<script>/)
  assert.equal((await open({ session }, '/items/99')).status, 404)
  assert.equal((await open({ session: 'different-session' })).status, 404)
  assert.equal(stub.mock.callCount(), 3)
})

test('从执行记录直接打开唯一且身份一致的指数报价，多条、错配和缺少单位时保留目录', async (t) => {
  const execution = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const quote = { index_id: 'INDEX:SSE:000001', name: '上证指数', price: 3490, units: { price: 'point' } }
  const saved = {
    evidence_id: id, scope: { operation: 'market_quote', entity_id: quote.index_id },
    values: { items: [quote], warnings: ['受控数据'] },
  }
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.pathname, '/executions/' + execution + '/evidence')
    return Response.json([saved])
  })
  const view = createEvidenceView(origin, 'token')
  const open = async (path = '') => {
    const page = await view(new Request(origin + evidenceHref({ execution }, id, path)))
    assert.equal(page.status, 200)
    return (await page.text()).split('<details>')[0]
  }
  assert.match(await open(), /3490 <span class="unit">点/)
  assert.doesNotMatch(await open(), /元\/股/)
  for (const items of [
    [quote, { ...quote, price: 3501 }],
    [{ ...quote, index_id: 'INDEX:CSI300' }],
    [{ ...quote, units: { price: '' } }],
  ]) {
    saved.values.items = items
    assert.match(await open(), /本次留存资料/)
    assert.doesNotMatch(await open(), /3490 <span/)
  }
  assert.match(await open('/items/0'), /单位待核对/)
})

test('出处页区分站内留存的外部资料、内部记录和实际火火工具', async (t) => {
  const external = {
    evidence_id: id, status: 'ok',
    source: 'akshare.stock_zh_index_spot_sina + akshare.stock_market_activity_legu',
    data: { indices: [{ 名称: '上证50', 最新价: 2808.5359 }] },
  }
  const local = { evidence_id: id, status: 'ok', source: 'research_entities.repository', data: { quote_found: false } }
  const article = { evidence_id: id, status: 'ok', data: { records: [
    { 标题: '市场新闻', 来源: '发布机构', 链接: 'https://example.org/news' },
  ] } }
  let result: unknown = external
  let tool_id = 'market_overview_lookup'
  t.mock.method(globalThis, 'fetch', async () => Response.json({ result, context: { tool_id } }))
  const view = createEvidenceView(origin, 'token')
  const open = async (path = '') => {
    const response = await view(new Request(origin + evidenceHref({ session }, id, path)))
    assert.equal(response.status, 200)
    return (await response.text()).split('<details>')[0]
  }
  const index = await open('/indices/0')
  assert.match(index, /外部数据/)
  assert.match(index, /数据提供方<\/dt><dd>新浪财经/)
  assert.match(index, /火火工具<\/dt><dd>市场概览/)
  assert.doesNotMatch(index, /乐咕乐股|akshare\.|外部链接/)
  assert.match(await open(), /新浪财经、乐咕乐股/)
  result = local
  tool_id = 'index_lookup'
  const internal = await open()
  assert.match(internal, /火火内部记录/)
  assert.match(internal, /记录来源<\/dt><dd>火火实体资料库/)
  assert.match(internal, /火火工具<\/dt><dd>指数查询/)
  assert.doesNotMatch(internal, /外部数据|Skill|research_entities/)
  result = article
  tool_id = 'market_news_lookup'
  const news = await open('/records/0')
  assert.match(news, /发布方<\/dt><dd>发布机构/)
  assert.match(news, /打开新闻原文<\/a> <span class="origin">外部链接/)
})

test('回答出处核对历史编号、精确条目及同一会话；无引用时另列本轮查询', async (t) => {
  const foreign = 'b'.repeat(64)
  const failed = 'c'.repeat(64)
  const stale = 'd'.repeat(64)
  const pool = 'e'.repeat(64)
  const news = { evidence_id: id, status: 'ok', data: { records: [
    { 标题: '收盘快讯甲' }, { 标题: '收盘快讯乙' },
  ] } }
  t.mock.method(globalThis, 'fetch', async (_input: string, init: RequestInit) => {
    const { evidence_id, session_id } = JSON.parse(String(init.body))
    if (session_id !== session || evidence_id === foreign) return Response.json({}, { status: 400 })
    if (evidence_id === pool) return Response.json({
      result: { evidence_id, status: 'ok', data: { pool_type: '跌停' } },
      context: { tool_id: 'limit_pool_lookup' },
    })
    return Response.json({
      result: evidence_id === id ? news : { evidence_id, status: evidence_id === failed ? 'unavailable' : 'ok' },
      context: { tool_id: 'market_news_lookup' },
    })
  })
  const resultEvent = (turn: number, evidenceId: string) => ({
    type: 'tool/result', surfaceOp: 'append',
    data: { turn, message: {}, meta: [{ href: evidenceHref({ session }, evidenceId) }] },
  } as unknown as SessionEvent)
  const open = async (text: string) => {
    const view = createAnswerEvidence(origin, 'token', async () => ({
      target: {
        type: 'assistant/message', data: { turn: 2, message: { content: [
          { type: 'text', text }, { type: 'reasoning', text: stale },
        ] } },
      } as unknown as SessionEvent,
      events: [resultEvent(1, stale), resultEvent(2, id), resultEvent(2, failed)],
    }))
    const response = await view(new Request(origin + answerEvidencePath + '?' + new URLSearchParams({ session, seq: '5' })))
    assert.equal(response.status, 200)
    return response.json()
  }
  const root = { label: '市场快讯', href: evidenceHref({ session }, id), origin: 'external' }
  assert.deepEqual(await open(`证据 \`${id}\` / ${foreign} / ${failed}`), { cited: [root], queried: [] })
  assert.deepEqual(await open(`[原文](${evidenceHref({ session: 'other-session' }, id, '/records/1')})`), {
    cited: [{ label: '收盘快讯乙', href: evidenceHref({ session }, id, '/records/1'), origin: 'external' }], queried: [],
  })
  assert.deepEqual(await open(`[无效条目](${evidenceHref({ session }, id, '/records/20')})`), {
    cited: [], queried: [root],
  })
  assert.deepEqual(await open(`股池 ${pool}`), {
    cited: [{ label: '跌停股池', href: evidenceHref({ session }, pool), origin: 'external' }], queried: [root],
  })
  assert.deepEqual(await open('这里有查询结论，模型没有附链接'), { cited: [], queried: [root] })
})
