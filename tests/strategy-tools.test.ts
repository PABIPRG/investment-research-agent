import test from 'node:test'
import assert from 'node:assert/strict'
import { createStrategyTools, strategyConfirmed } from '../product/chat/strategy-tools.js'
import { createStrategyBridge } from '../product/ui/strategies/bridge.js'
const approved = { answers: [{ id: 'strategy-confirm', selected: ['确认执行'] }] }
test('策略确认只接受原生单选；自由回答/跳过/伪造不提交', () => {
  assert.equal(strategyConfirmed(approved), true)
  for (const a of [
    null,
    {},
    { answers: [] },
    { answers: [{ id: 'strategy-confirm', custom: '确认执行', selected: ['确认执行'] }] },
    { answers: [{ id: 'strategy-confirm', selected: ['确认执行', '暂不执行'] }] },
    { answers: [{ id: 'wrong', selected: ['确认执行'] }] },
  ])
    assert.equal(strategyConfirmed(a), false)
})
test('历史光伏查询只转发固定指数与时点，失败不伪装成策略提交未知', async () => {
  const previous = globalThis.fetch
  const seen: any[] = []
  globalThis.fetch = async (url: any, init: any) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) })
    return Response.json({ sector_constituents: { index_code: '970035', as_of: '2024-05-20' } })
  }
  const exec = {
    agent: { session: { id: 'trusted-session' } },
    callId: 'call-sector',
    signal: new AbortController().signal,
  } as any
  try {
    const read = createStrategyTools('http://127.0.0.1:18840', 'fixture')[0]
    const result = (await read.execute(
      { sector_index_code: '970035', sector_as_of: '2024-05-20' },
      exec,
    )) as any
    assert.equal(result.sector_constituents.as_of, '2024-05-20')
    assert.equal(seen[0].url, 'http://127.0.0.1:18840/strategies/query')
    assert.equal(seen[0].body.sector_index_code, '970035')
    await assert.rejects(read.execute({ sector_index_code: '970035' }, exec))
    globalThis.fetch = async () => {
      throw Error('offline')
    }
    const unavailable = (await read.execute({}, exec)) as any
    assert.equal(unavailable.status, 'unavailable')
    assert.equal('request_key' in unavailable, false)
  } finally {
    globalThis.fetch = previous
  }
})
test('任意板块名称走同一工具入口，不用为CPO或航天另开工具', async () => {
  const previous = globalThis.fetch
  const seen: any[] = []
  globalThis.fetch = async (url: any, init: any) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) })
    return Response.json({
      universe: { query: seen.at(-1).body.universe_name, snapshot_kind: 'current_snapshot' },
    })
  }
  const exec = {
    agent: { session: { id: 'trusted-session' } },
    callId: 'call-universe',
    signal: new AbortController().signal,
  } as any
  try {
    const read = createStrategyTools('http://127.0.0.1:18840', 'fixture')[0]
    for (const name of ['光伏板块', 'CPO板块', '航天板块']) {
      const result = (await read.execute({ universe_name: name }, exec)) as any
      assert.equal(result.universe.query, name)
    }
    assert.deepEqual(
      seen.map((item) => item.body.universe_name),
      ['光伏板块', 'CPO板块', '航天板块'],
    )
    await assert.rejects(read.execute({ universe_as_of: '2024-05-20' }, exec))
    await assert.rejects(
      read.execute(
        { universe_name: 'CPO板块', sector_index_code: '970035', sector_as_of: '2024-05-20' },
        exec,
      ),
    )
  } finally {
    globalThis.fetch = previous
  }
})
test('策略工具先预览再等原生回答；取消不commit，可信身份不能覆盖', async () => {
  const previous = globalThis.fetch
  const seen: any[] = []
  globalThis.fetch = async (url: any, init: any) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) })
    return Response.json(
      String(url).endsWith('/prepare')
        ? { preview_id: 'private-preview', request_key: 'unused', summary: '受控策略范围' }
        : { run: { status: 'completed' } },
    )
  }
  const exec = {
    agent: { session: { id: 'trusted-session' } },
    callId: 'call-1',
    signal: new AbortController().signal,
  } as any
  try {
    const cancel = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => ({
      answers: [],
    }))[1]
    assert.equal(
      ((await cancel.execute({ action: 'create', payload: {} }, exec)) as any).status,
      'cancelled',
    )
    assert.equal(seen.length, 1)
    assert.equal(seen[0].body.session_id, 'trusted-session')
    const ok = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => approved)[1]
    await ok.execute({ action: 'create', payload: {} }, exec)
    assert.equal(seen.length, 3)
    assert.ok(seen[2].url.endsWith('/commit'))
    assert.equal(seen[1].body.request_key, seen[2].body.request_key)
    await assert.rejects(ok.execute({ action: 'create', payload: {}, session_id: 'forged' }, exec))
    assert.equal(seen.length, 3)
  } finally {
    globalThis.fetch = previous
  }
})
test('页面桥限定路径与身份；提交失败明确保留未知，不自动重试', async () => {
  const previous = globalThis.fetch
  const seen: any[] = []
  globalThis.fetch = async (url: any, init: any) => {
    seen.push({ url: String(url), body: JSON.parse(init.body) })
    throw Error('network')
  }
  try {
    const bridge = createStrategyBridge('http://127.0.0.1:18840', 'fixture')
    const r = await bridge(
      new Request('http://local/api/huohuo/strategy-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'commit', preview_id: 'x', request_key: 'k' }),
      }),
    )
    assert.equal(r.status, 503)
    assert.match((await r.json()).detail, /可能已接受/)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].body.session_id, 'ui-strategy-owner')
    const bad = await bridge(
      new Request('http://local/api/huohuo/strategy-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation: 'commit', session_id: 'forged' }),
      }),
    )
    assert.equal(bad.status, 400)
    assert.equal(seen.length, 1)
  } finally {
    globalThis.fetch = previous
  }
})
