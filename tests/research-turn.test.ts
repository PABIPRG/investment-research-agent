import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { installStockResearch } from '../product/chat/stock-research.js'
import { createResearchTools } from '../product/tools/research-tools.js'
import { createMarketTools } from '../product/chat/market-tools.js'
import { bindResearchTurn, userResearchScope, researchHeaders } from '../product/chat/research-turn.js'
import { createMandateTools } from '../product/chat/mandate-tools.js'

test('本轮限定市场优先于公司联读，报价、持仓写入和引用不扩大查询', () => {
  for (const [query, expected] of [
    ['只看 A 股，比亚迪最近有什么变化？', 'CN'],
    ['分析中国神华的财报，仅限境内披露', 'CN'],
    ['两地财报这次不查港股', 'CN'],
    ['港股除外，核对比亚迪的公告', 'CN'],
    ['核对比亚迪的公告，港股除外', 'CN'],
    ['港股不看，看看比亚迪的公告', 'CN'],
    ['港股先不用查，核对比亚迪的公告', 'CN'],
    ['香港市场暂不考虑，看看比亚迪的财报', 'CN'],
    ['港股不要联读，只核对比亚迪最新公告', 'CN'],
    ['除 H 股以外，核对两地公告', 'CN'],
    ['只看港股，港股除外', 'restricted'],
    ['北交所不看，只看 A 股', 'SSE+SZSE'],
    ['港股和北交所都不看，核对公告', 'SSE+SZSE'],
    ['只看A股不看港股的公告', 'CN'],
    ['只看A股不要看港股', 'CN'],
    ['港股之外，核对比亚迪的公告', 'CN'],
    ['只看A股和北交所', 'CN'],
    ['看看 A 股公告，不看港股', 'CN'],
    ['港股不看 A 股，查腾讯控股', 'HKEX'],
    ['只想看比亚迪的 A 股公告', 'CN'],
    ['仅限这次查询深圳 A 股财报', 'CN'],
    ['不用看比亚迪港股的消息', 'CN'],
    ['看一下这几只A股最近有什么变化', 'issuer'],
    ['只看两个市场各自的公司公告', 'primary'],
    ['只查港交所公告', 'HKEX'],
    ['只看 H 股，比较一下报表', 'HKEX'],
    ['只看 A 股，也只看 H 股', 'restricted'],
    ['只看沪深，不看北交所', 'SSE+SZSE'],
    ['只看北交所，研究中国铀业、贝特瑞', 'BSE'],
    ['只看深交所', 'SZSE'],
    ['只看上交所', 'SSE'],
    ['不看北交所', 'SSE+SZSE+HKEX'],
    ['只看 A 股但不看北交所', 'SSE+SZSE'],
    ['只看港股，不看 A 股', 'HKEX'],
    ['不看港股也不看北交所', 'SSE+SZSE'],
    ['只看北交所和港股', 'BSE+HKEX'],
    ['看看我持仓的比亚迪最近有什么变化', 'issuer'],
    ['中国神华 A+H 两地披露差在哪里', 'issuer'],
    ['看看比亚迪最近发生了什么', 'issuer'],
    ['核对002594和920185的财报', 'issuer'],
    ['查腾讯控股的财报', 'issuer'],
    ['比亚迪 A 股今天的股价怎么样', 'primary'],
    ['给比亚迪加一条交易记录', 'primary'],
    ['只看这个柜台的公司公告', 'primary'],
  ])
    assert.equal(userResearchScope(query), expected, query)
})

test('聊天桥只传程序从本轮直接提问算出的范围，不转发用户原文，不跨会话重用', async (t) => {
  let hook: any
  installStockResearch({
    on(_name: string, fn: unknown) {
      hook = fn
    },
  } as any)
  const agent = { session: { id: 'scope-a' } }
  const controller = new AbortController()
  const question = '看看我持仓的中国神华最近有什么变化'
  const invoke = (text: string) =>
    hook({ agent, signal: controller.signal }, async () => ({
      kind: 'accept',
      messages: [
        { id: 'current', source: { kind: 'user' }, content: [{ type: 'text', text }] },
        {
          id: 'quote',
          source: { kind: 'huohuo-selection-reference' },
          content: [{ type: 'text', text: '只看境内' }],
        },
      ],
    }))
  await invoke(question)
  assert.deepEqual(researchHeaders({ session: { id: 'other' } }), {})
  const calls: RequestInit[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, opts: RequestInit) => {
    calls.push(opts)
    return Response.json({ status: 'ok' })
  })
  const tool = createResearchTools('http://127.0.0.1:1', 'test').find(
    (t) => t.name === 'financials_lookup',
  )!
  const exec = { agent, signal: controller.signal, callId: 'one' } as any
  await tool.execute({ confirmation_id: 'c' }, exec)
  assert.equal(new Headers(calls[0].headers).get('X-Huohuo-Research-Scope'), 'issuer')
  assert.ok(!JSON.stringify(calls).includes(question))
  await invoke('只看A股')
  await tool.execute({ confirmation_id: 'c' }, { ...exec, callId: 'two' })
  assert.equal(new Headers(calls[1].headers).get('X-Huohuo-Research-Scope'), 'CN')
  await invoke('只看北交所')
  await createMarketTools('http://127.0.0.1:1', 'test')[0].execute(
    { operation: 'quotes', confirmation_id: 'c' }, { ...exec, callId: 'three' },
  )
  assert.equal(new Headers(calls[2].headers).get('X-Huohuo-Research-Scope'), 'BSE')
  await assert.rejects(async () => tool.execute({ confirmation_id: 'c', scope: 'issuer' }, exec))
  controller.abort()
  assert.deepEqual(researchHeaders(agent), {})
})

test('从聊天中拆出的检索词只对照完整名录，模型无法打开外部联想', async (t) => {
  const agent = { session: { id: 'privacy' } }
  const signal = new AbortController().signal
  const calls: Headers[] = []
  t.mock.method(globalThis, 'fetch', async (_url: unknown, opts: RequestInit) => {
    calls.push(new Headers(opts.headers))
    return Response.json({ status: 'ok' })
  })
  const tools = [...createMandateTools('http://127.0.0.1:1', 'test'), ...createResearchTools('http://127.0.0.1:1', 'test')]
  const request = (name: string, args: object) => tools.find(tool => tool.name === name)!.execute(args,
    { agent, signal, callId: String(calls.length + 1) } as any)
  const raw = '帮我分析我的股票002594，备注：私房钱，卡号 622202'
  bindResearchTurn(agent, signal, raw)
  await request('resolve_research_scope', { query: raw })
  await request('resolve_research_scope', { query: '622202' })
  await request('search_securities', { query: '622202' })
  await request('security_lookup', { name: '私房钱' })
  bindResearchTurn(agent, signal, '今年要用年底买房首付')
  await request('resolve_research_scope', { query: '年底买房首付' })
  assert.equal(calls.length, 5)
  for (const h of calls) {
    assert.equal(h.get('X-Huohuo-Directory-Mode'), 'catalog')
    assert.doesNotMatch(JSON.stringify([...h]), /622202|私房钱|首付/)
  }
  bindResearchTurn(agent, signal, '影石创新')
  await request('resolve_research_scope', { query: '影石创新' })
  assert.equal(calls.at(-1)!.get('X-Huohuo-Directory-Mode'), 'catalog')
  const list = '帮我看下影石创新、00700，最近 5 天内有回购吗？'
  bindResearchTurn(agent, signal, list)
  await request('resolve_research_scope', { query: list })
  assert.equal(calls.at(-1)!.get('X-Huohuo-Directory-Mode'), 'catalog')
  await request('search_securities', { query: '00700' })
  assert.equal(calls.at(-1)!.get('X-Huohuo-Directory-Mode'), 'catalog')
  for (const note of ['年底买房首付','近期有贷款 622202','我的卡号']) {
    for (const separator of ['，','、','和',' ']) {
      const query = '帮我看下影石创新、00700' + separator + note
      bindResearchTurn(agent, signal, query)
      await request('resolve_research_scope', { query })
      assert.equal(calls.at(-1)!.get('X-Huohuo-Directory-Mode'), 'catalog')
    }
  }
})

test('两股报价和财报比较先核对名单，数量和账户说明不能触发自动确认', async () => {
  let hook: any
  const calls: string[] = []
  const agent = { session: { id: 'list' } }
  installStockResearch({
    on(_name: string, fn: unknown) { hook = fn },
    tools: { execute: async ({ name }: { name: string }) => {
      calls.push(name)
      return { isError: false, value: name === 'resolve_research_scope'
        ? { ok: true, data: { explicit_stock_list: true, snapshot_id: 's', version: 'v', discussion_subjects: [{}, {}] } }
        : { confirmations: [] } }
    } },
  } as any)
  const ask = async (text: string) => {
    calls.length = 0
    await hook({ agent, signal: new AbortController().signal }, async () => ({
      kind: 'accept', messages: [{ id: 'x', source: { kind: 'user' }, content: [{ type: 'text', text }] }],
    }))
    return calls
  }
  const cases = JSON.parse(readFileSync('tests/fixtures/stock-research-cases.json', 'utf8'))
  for (const query of ['帮我看一下600519、000858股价怎么样', '002594和300750股价如何',
    '帮我对比一下中国铀业、睿智医药、影石创新的财报', '帮我核对600519、000858的财报',
    '只看沪深，不看北交所，帮我分析中国铀业、睿智医药', '只查北交所，帮我对比贝特瑞、万达轴承的财报',
    '不要港股，帮我分析中国铀业、睿智医药的股价',
    '请核对600519、000858的更正公告', '帮我核对中国铀业、睿智医药的更正公告，看看会怎样影响股价',
    '影石创新，看看最近的公告', ...cases.lists.map(([query]: [string, string[]]) => query)]) {
    assert.deepEqual(await ask(query), ['resolve_research_scope', 'confirm_research_entities'], query)
  }
  for (const query of ['分析我的股票，持股100股、200股', '比较两份财报，解释一下差异', '请对比年报和季报，别查股票',
    ...cases.documents]) {
    assert.deepEqual(await ask(query), [], query)
  }
})
