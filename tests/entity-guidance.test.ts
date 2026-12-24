import assert from 'node:assert/strict'
import test from 'node:test'
import { createEntityConfirmationTool } from '../product/chat/entity-tools.js'
import {
  bindResearchTurn,
  disclosureChoice,
  researchHeaders,
} from '../product/chat/research-turn.js'
import { pendingDirectory } from '../product/entities/directory-issues.js'
import { searchMessage } from '../product/ui/investment/search-model.js'

const query = '对比股票001280、688775、00700的财报'
const entity = (code: string, exchange = 'SSE') => ({
  entity_id: 'stock:' + code,
  entity_type_code: 'ENTITY_01_01',
  identifiers: { exchange },
  canonical_name: '样本' + code,
})
const resolved = (code: string, exchange?: string) => ({
  subject_id: 'id-' + code,
  raw_text: code,
  candidates: [entity(code, exchange)],
})
const issue = { upstream: 'mainland', reason: 'upstream_disabled' }
const blocked = {
  raw_query: query,
  explicit_stock_list: true,
  discussion_subjects: [
    ...['001280', '688775'].map((code) => ({
      subject_id: 'id-' + code,
      raw_text: code,
      lookup_status: 'unavailable',
      candidates: [],
      directory_issues: [issue],
    })),
    resolved('00700', 'HKEX'),
  ],
}
const original = { snapshot_id: 'one', version: 'v1' }
const replacement = { snapshot_id: 'two', version: 'v2' }

function turn(question = query) {
  const agent = { session: { id: 'test' } }
  const controller = new AbortController()
  bindResearchTurn(agent, controller.signal, question)
  return { agent, controller, input: { agent, signal: controller.signal, callId: 'one' } as any }
}
const answer = (q: any, choice = 0) => ({ id: q.id, selected: [q.options[choice].label] })
const tool = (ask: (questions: any[]) => Promise<any>) =>
  createEntityConfirmationTool('http://127.0.0.1:1', 'fixture', ask)

test('名录停用先合并提醒，跳过两只不影响港股；不可执行任意来源或把超时当成停用', async (t) => {
  let phase = 0
  const { input } = turn()
  const unusable = {
    status: 'unavailable' as const,
    usable_for_confirmation: false,
    candidates: [],
  }
  assert.match(searchMessage({ ...unusable, ...{ directory_issues: [issue] } }), /沪深.*已停用/)
  assert.doesNotMatch(
    searchMessage({
      ...unusable,
      ...{ directory_issues: [{ upstream: 'https://example.invalid', reason: 'disabled' }] },
    }),
    /停用|配置|https:/,
  )
  t.mock.method(globalThis, 'fetch', async (url: any, init: any) => {
    if (new URL(url).pathname === '/entities/snapshot') return Response.json(blocked)
    assert.equal(new URL(url).pathname, '/entities/confirm')
    assert.deepEqual(JSON.parse(init.body).choices, { 'id-00700': 'stock:00700' })
    return Response.json({ confirmations: [{ confirmation_id: 'hk' }] })
  })
  const result: any = await tool(async (qs) => {
    assert.equal(qs.length, 1)
    const [q] = qs
    if (++phase === 1) {
      assert.match(q.question, /沪深.*已停用/)
      assert.match(q.question, /001280.*688775/)
      assert.doesNotMatch(q.id, /001280|688775/)
      return { answers: [{ id: q.id, selected: ['先看其他证券'] }] }
    }
    assert.match(q.options[0].label, /00700/)
    return { answers: [answer(q)] }
  }).execute(original, input)
  assert.equal(phase, 2)
  assert.equal(result.unresolved.length, 2)
})

test('名录仍停用时不静默漏掉股票，只有用户明确要求才再查一次', async (t) => {
  const { input } = turn()
  const phases: string[] = []
  let lookups = 0
  t.mock.method(globalThis, 'fetch', async (url: any) => {
    const path = new URL(url).pathname
    if (path === '/entities/resolve') {
      lookups++
      return Response.json(replacement)
    }
    assert.equal(path, '/entities/snapshot')
    return Response.json(blocked)
  })
  const confirm = createEntityConfirmationTool(
    'http://127.0.0.1:1',
    'fixture',
    async (qs, _, phase) => {
      phases.push(phase ?? 'entities')
      const [q] = qs as any[]
      assert.match(q.question, /沪深证券名录已停用/)
      if (phases.length === 1) return { answers: [answer(q)] }
      assert.match(q.question, /仍需配置/)
      return { answers: [{ ...answer(q), custom: '重新匹配' }] }
    },
  )
  const result: any = await confirm.execute(original, input)
  assert.equal(lookups, 1)
  assert.deepEqual(phases, ['directory', 'directory-1'])
  assert.deepEqual(result.unresolved[0].directory_issues, [issue])
  assert.equal(result.unresolved[2].directory_issues, undefined)
  assert.equal(result.confirmed, false)
})

test('只为本地白名单目录提供入口；研究范围仅限当轮，过期回答不能改变新一轮', () => {
  const request = (id: string) => ({ key: 'one', questions: [{ id: 'hh-directory:v1:' + id }] })
  assert.deepEqual(pendingDirectory(request('bse,hkex'))?.sources, ['bse', 'hkex'])
  for (const invalid of ['bse,bse', 'mainland,', '__proto__', 'bse,https://example.invalid']) {
    assert.equal(pendingDirectory(request(invalid)), undefined)
  }
  const { agent, controller } = turn()
  const first = disclosureChoice(agent)!
  first(false)
  assert.deepEqual(researchHeaders(agent), {})
  bindResearchTurn(agent, controller.signal, query, 'next')
  assert.throws(() => first(true), /当前对话已变化/)
  assert.equal(researchHeaders(agent)['X-Huohuo-Research-Scope'], 'issuer')
  const next = disclosureChoice(agent)!
  controller.abort()
  assert.throws(() => next(false), /当前对话已变化/)
  assert.deepEqual(researchHeaders(agent), {})
})

test('重试只按原范围在本地重新解析，确认必须使用新版本和新选项', async (t) => {
  const { input } = turn('只看沪深和港股的财报')
  const calls: string[] = []
  const next = {
    ...replacement,
    discussion_subjects: [
      resolved('001280', 'SZSE'),
      resolved('688775'),
      resolved('00700', 'HKEX'),
    ],
  }
  t.mock.method(globalThis, 'fetch', async (url: any, init: any) => {
    const path = new URL(url).pathname
    const payload = JSON.parse(init.body)
    calls.push(path)
    if (path === '/entities/snapshot')
      return Response.json(payload.snapshot_id === 'one' ? blocked : next)
    if (path === '/entities/resolve') {
      assert.equal(payload.query, query)
      assert.equal(new Headers(init.headers).get('X-Huohuo-Directory-Mode'), 'catalog')
      assert.equal(new Headers(init.headers).get('X-Huohuo-Research-Scope'), 'SSE+SZSE+HKEX')
      return Response.json(next)
    }
    assert.equal(path, '/entities/confirm')
    assert.equal(payload.snapshot_id, 'two')
    assert.equal(payload.version, 'v2')
    assert.equal(Object.keys(payload.choices).length, 3)
    return Response.json({ confirmations: [{ confirmation_id: 'all' }] })
  })
  let phase = 0
  await tool(async (qs) => {
    if (++phase === 1) return { answers: [{ id: qs[0].id, selected: ['重新匹配'] }] }
    return { answers: qs.map((q) => answer(q)) }
  }).execute(original, input)
  assert.equal(phase, 2)
  assert.deepEqual(calls, [
    '/entities/snapshot',
    '/entities/resolve',
    '/entities/snapshot',
    '/entities/confirm',
  ])
})

test('A 股和港股候选只确认一只，当轮可收窄披露范围；同一港股的两个柜台不触发跨市场问题', async (t) => {
  let candidates = [entity('002594', 'SZSE'), entity('01211', 'HKEX'), entity('81211', 'HKEX')]
  t.mock.method(globalThis, 'fetch', async (url: any, init: any) => {
    if (new URL(url).pathname === '/entities/snapshot')
      return Response.json({
        discussion_subjects: [{ subject_id: 'byd', raw_text: '比亚迪', candidates }],
      })
    assert.deepEqual(JSON.parse(init.body).choices, { byd: candidates[0].entity_id })
    return Response.json({ confirmations: [{ confirmation_id: 'byd' }] })
  })
  for (const [query, choice, count, scope] of [
    ['核对比亚迪财报', 0, 2, 'issuer'],
    ['核对比亚迪财报', 1, 2, undefined],
    ['核对比亚迪财报', -1, 2, undefined],
    ['只看A股的比亚迪财报', 0, 1, 'CN'],
    ['查比亚迪股价', 0, 1, undefined],
    ['查比亚迪股份两地披露', 0, 1, 'issuer'],
  ] as const) {
    if (query.includes('股份')) candidates = candidates.slice(1)
    const { agent, input } = turn(query)
    await tool(async (qs) => {
      assert.equal(qs.length, count)
      if (count === 2) assert.match(qs[1].question, /公告.*财报/)
      return {
        answers: [answer(qs[0]), ...(choice >= 0 && count === 2 ? [answer(qs[1], choice)] : [])],
      }
    }).execute(original, input)
    bindResearchTurn(agent, input.signal, query)
    assert.equal(researchHeaders(agent)['X-Huohuo-Research-Scope'], scope)
  }
})
