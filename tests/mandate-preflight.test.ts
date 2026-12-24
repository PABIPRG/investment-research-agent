import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createMandateTools } from '../product/chat/mandate-tools.js'

const args = {
  confirmation_id: 'confirmed-object',
  goal: '合成价格提醒',
  scope: { entity_id: 'SEC:CN:A:600519', exchange: 'SSE', operation: 'market_quote' },
  contact_note: '仅本地查看',
  contact_rule: {
    mode: 'condition',
    condition: { type: 'numeric', metric: 'price', operator: '>=', threshold: 105 },
  },
}
const data = { mandate: { mandate_id: 'MND_' + 'b'.repeat(32), status: 'tracking' } }

function context(callId: string, turn = 17, session = 's') {
  return {
    agent: {
      session: { id: session },
      ctx: { sessionProjections: { stateOf: () => ({ openTurnStartSeq: turn, lastTurn: turn }) } },
    },
    callId,
    signal: new AbortController().signal,
  } as any
}

function fixture(t: TestContext) {
  const counts = { reads: 0, writes: 0, prompts: 0 }
  const questions: string[] = []
  const options = {
    accept: true,
    lost: false,
    persist: true,
    ready: true,
    failRead: false,
    malformed: false,
  }
  let latestUser = ''
  let receipt: any
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    if (url.pathname === '/mandates/preflight') {
      counts.reads++
      if (options.failRead) throw Error('unavailable')
      if (options.malformed) return Response.json({ status: 'saved', data: {} })
      if (!options.ready) return Response.json({ detail: '该指数未接入指数点位提醒' }, { status: 400 })
      if (
        receipt &&
        (receipt.source_message_ref
          ? receipt.source_message_ref === body.source_message_ref
          : receipt.request_key === body.request_key) &&
        receipt.session_id === body.session_id &&
        receipt.goal === body.goal &&
        receipt.contact_rule.condition.threshold === body.contact_rule.condition.threshold
      )
        return Response.json({ status: 'saved', request_key: receipt.request_key, data })
      return Response.json(body.scope.entity_id === 'INDEX:SSE:000001'
        ? { status: 'ready', index_label: '上证指数（000001.SH）' } : { status: 'ready' })
    }
    assert.equal(url.pathname, '/mandates')
    counts.writes++
    if (options.persist) receipt = body
    if (options.lost) throw Error('controlled lost response')
    return Response.json(data, { status: 201 })
  })
  function factory() {
    const tool = createMandateTools('http://127.0.0.1:18000', 'controlled', async (items) => {
      counts.prompts++
      questions.push((items[0] as { question: string }).question)
      return {
        answers: [{ id: 'business-confirm', selected: [options.accept ? '确认执行' : '取消'] }],
      }
    }).find((x) => x.name === 'create_mandate')!
    return (id: string, input = args, turn?: number, session?: string) => {
      const exec = context(id, turn, session)
      if (latestUser)
        exec.agent.session.deriveMessages = () => [
          { role: 'user', source: { kind: 'user' }, id: latestUser },
          { role: 'user', source: { kind: 'runtime-context' }, id: 'dynamic-' + id },
          { role: 'user', source: { kind: 'user-question-reply' }, id: 'answer-' + id },
        ]
      return tool.execute(input, exec) as Promise<any>
    }
  }
  return {
    run: factory(),
    factory,
    options,
    counts,
    questions,
    receipt: () => receipt,
    user: (id: string) => {
      latestUser = id
    },
  }
}

test('同一指令更换调用编号或参数排列顺序，只确认一次，重装工具后查询持久回执', async (t) => {
  const f = fixture(t)
  const reordered = {
    ...args,
    scope: { operation: 'market_quote', exchange: 'SSE', entity_id: 'SEC:CN:A:600519' },
  }
  const [a, b] = await Promise.all([f.run('a'), f.run('b', reordered)])
  assert.equal(a.ok, true)
  assert.deepEqual(a, b)
  assert.equal(f.receipt().source_message_ref, 'turn:17')
  assert.deepEqual(f.counts, { reads: 1, writes: 1, prompts: 1 })
  for (const replay of [f.run('c'), f.factory()('d')]) {
    const result = await replay
    assert.equal(result.reused, true)
    assert.equal(result.request_key, a.request_key)
    assert.deepEqual(result.data, data)
  }
  assert.deepEqual(f.counts, { reads: 3, writes: 1, prompts: 1 })
})

test('更换会话、用户的新指令和修改条件均需新的保存授权', async (t) => {
  const f = fixture(t)
  await f.run('1')
  await f.run('2', args, 18)
  await f.run('3', args, 18, 'other')
  await f.run(
    '4',
    {
      ...args,
      contact_rule: {
        ...args.contact_rule,
        condition: { ...args.contact_rule.condition, threshold: 106 },
      },
    },
    18,
    'other',
  )
  assert.deepEqual(f.counts, { reads: 4, writes: 4, prompts: 4 })
})

test('预检核实的指数名称与点位进入唯一授权，不能按股票金额展示', async (t) => {
  const f = fixture(t)
  const input = {
    ...args,
    scope: { ...args.scope, entity_id: 'INDEX:SSE:000001' },
    contact_rule: { ...args.contact_rule, condition: {
      ...args.contact_rule.condition, operator: '<=', threshold: 3500,
    } },
  }
  assert.equal((await f.run('index', input)).ok, true)
  assert.equal((await f.run('retry', input)).reused, true)
  assert.deepEqual(f.counts, { reads: 2, writes: 1, prompts: 1 })
  assert.match(f.questions[0], /上证指数（000001.SH）/)
  assert.match(f.questions[0], /不高于 3500 点/)
  assert.match(f.questions[0], /首次.*持续满足.*不重复/)
  assert.doesNotMatch(f.questions[0], /元\/股|股票价格/)
})

test('修改指数点位沿用既有提醒间隔，取消或条件不支持时不写入', async (t) => {
  const scope = { ...args.scope, entity_id: 'INDEX:SSE:000001' }
  const confirmed = { entity_id: scope.entity_id, label: '上证指数（000001.SH）' }
  const rule = { ...args.contact_rule, cooldown_minutes: 15 }
  const questions: string[] = []
  let writes = 0
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (init.body) writes++
    assert.equal(url.pathname, '/mandates/' + data.mandate.mandate_id)
    return Response.json({ ...data, revision: { scope, basis: { entity_confirmation: confirmed } },
      effective_rule: rule })
  })
  const tool = createMandateTools('http://127.0.0.1:18000', 'controlled', async (items) => {
    questions.push((items[0] as { question: string }).question)
    return { answers: [{ id: 'business-confirm', selected: ['取消'] }] }
  }).find((x) => x.name === 'manage_mandate')!
  const run = (op: string) => tool.execute({
    mandate_id: data.mandate.mandate_id, expected_revision: 1, expected_generation: 0, action: 'revise',
    definition: { goal: '提醒', contact_note: '到点提醒', scope,
      contact_rule: { ...args.contact_rule, condition: { ...rule.condition, operator: op, threshold: 3480 } } },
  }, context('revise-' + op))
  await run('>')
  assert.match(questions[0], /上证指数（000001.SH）点位高于 3480 点/)
  assert.match(questions[0], /间隔 15 分钟/)
  assert.doesNotMatch(questions[0], /60 分钟|元\/股/)
  await run('==')
  assert.equal(questions.length, 1)
  assert.equal(writes, 0)
})

test('能力拒绝、预检中断或无法核验的回执均不弹窗，不写入', async (t) => {
  const f = fixture(t)
  f.options.ready = false
  const rejected = await f.run('index', {
    ...args,
    scope: { ...args.scope, entity_id: 'INDEX:CSI500' },
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.http_status, 400)
  assert.match(JSON.stringify(rejected), /指数点位/)
  f.options.failRead = true
  assert.equal((await f.run('offline')).error, 'preflight_unavailable')
  f.options.failRead = false
  f.options.malformed = true
  assert.equal((await f.run('bad')).error, 'preflight_unavailable')
  assert.deepEqual(f.counts, { reads: 3, writes: 0, prompts: 0 })
})

test('提交回包丢失后只读核对，已落库返回原委托，结果未知不再请求授权或补写', async (t) => {
  for (const persist of [true, false])
    await t.test(String(persist), async (t) => {
      const f = fixture(t)
      f.options.lost = true
      f.options.persist = persist
      const first = await f.run('request')
      assert.equal(first.error, 'submission_unknown')
      const again = await f.run('different-id')
      if (persist) {
        assert.equal(again.ok, true)
        assert.equal(again.reused, true)
        assert.deepEqual(again.data, data)
      } else assert.equal(again.error, 'submission_unknown')
      assert.equal(again.request_key, first.request_key)
      assert.deepEqual(f.counts, { reads: 2, writes: 1, prompts: 1 })
      if (persist) {
        assert.equal((await f.run('request')).reused, true)
        assert.equal(f.counts.writes, 1)
      }
    })
})

test('同轮追加用户指令且调用号相同，不能复用上一次取消或成功，运行上下文与问答回传不算新指令', async (t) => {
  const f = fixture(t)
  f.user('original')
  f.options.accept = false
  assert.equal((await f.run('same')).saved, false)
  f.options.accept = true
  assert.equal((await f.run('retry')).saved, false)
  f.user('steered')
  assert.equal((await f.run('same')).ok, true)
  assert.equal((await f.run('retry-2')).reused, true)
  const saved = f.receipt()
  f.user('independent')
  await f.run('same')
  assert.notEqual(f.receipt().request_key, saved.request_key)
  assert.equal(f.counts.prompts, 3)
  assert.equal(f.counts.writes, 2)
})

test('新轮次复用调用编号，仍需重新授权；不能取得可信轮次时只按原调用去重', async (t) => {
  const f = fixture(t)
  const a = await f.run('repeated')
  const b = await f.run('repeated', args, 18)
  assert.notEqual(a.request_key, b.request_key)
  f.options.accept = false
  const noTurn = Number.NaN
  await f.run('cancelled', args, noTurn)
  f.options.accept = true
  const c = await f.run('new', args, noTurn)
  assert.ok(c.data?.mandate)
  assert.equal(f.receipt().source_message_ref, undefined)
  assert.equal(f.counts.prompts, 4)
})

test('取消后模型在同一轮重试不再追问，用户下一次独立发起可以授权', async (t) => {
  const f = fixture(t)
  f.options.accept = false
  assert.equal((await f.run('1')).saved, false)
  f.options.accept = true
  assert.equal((await f.run('2')).saved, false)
  assert.equal(f.counts.prompts, 1)
  assert.equal(f.counts.writes, 0)
  assert.equal((await f.run('3', args, 18)).ok, true)
  assert.equal(f.counts.prompts, 2)
  assert.equal(f.counts.writes, 1)
})
