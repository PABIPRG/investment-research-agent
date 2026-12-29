import test from 'node:test'
import assert from 'node:assert/strict'
import {
  boundedStrategyChatView,
  createStrategyTools,
  losslessJson,
  strategyConfirmed,
  strategyChatView,
} from '../product/chat/strategy-tools.js'
import { createStrategyBridge } from '../product/ui/strategies/bridge.js'
import { heldPositionCount } from '../product/ui/strategies/model.js'
const approved = { answers: [{ id: 'strategy-confirm', selected: ['确认执行'] }] }
test('策略确认只接受原生单选；自由回答/跳过/伪造不提交', () => {
  assert.equal(strategyConfirmed(approved), true)
  for (const a of [
    null,
    {},
    { answers: [] },
    { ...approved, cancelled:true },
    { ...approved, pending:true },
    { answers: [{ id: 'strategy-confirm', custom: '确认执行', selected: ['确认执行'] }] },
    { answers: [{ id: 'strategy-confirm', selected: ['确认执行', '暂不执行'] }] },
    { answers: [{ id: 'wrong', selected: ['确认执行'] }] },
    {
      answers: [
        { id: 'strategy-confirm', selected: ['确认执行'] },
        { id: 'strategy-confirm', selected: ['确认执行'] },
      ],
    },
    {
      answers: [
        { id: 'strategy-confirm', selected: ['确认执行'] },
        { id: 'extra', selected: ['确认执行'] },
      ],
    },
  ])
    assert.equal(strategyConfirmed(a), false)
  const granted = {
    answers: [
      { id: 'strategy-confirm', selected: ['确认执行'] },
      { id: 'strategy-sources', selected: ['同时确认来源和权限'] },
    ],
  }
  assert.equal(strategyConfirmed(granted, true), true)
  assert.equal(strategyConfirmed({...granted, pending:true},true),false)
  assert.equal(strategyConfirmed({...granted, cancelled:true},true),false)
  assert.equal(
    strategyConfirmed({ answers: [{ id: 'strategy-confirm', selected: ['暂不执行'] }, granted.answers[1]] }, true),
    false,
  )
  assert.equal(
    strategyConfirmed(
      {
        answers: [
          { id: 'strategy-confirm', selected: ['确认执行'] },
          { id: 'strategy-sources', selected: ['同时确认来源和权限'] },
          { id: 'strategy-sources', selected: ['只保存策略'] },
        ],
      },
      true,
    ),
    false,
  )
})
test('策略工具回执规范化为无损 JSON', () => {
  assert.deepEqual(
    losslessJson({ zero: -0, missing: Number.NaN, infinite: Infinity, rows: [{ value: -0 }] }),
    { zero: 0, missing: null, infinite: null, rows: [{ value: 0 }] },
  )
})
test('组合回测缺少可选版本或费用字段时，提交与查询回执仍能被 DSH 原样接收', () => {
  const backtest = {
    reason: '样本外成交不足',
    extended_backtest: { engine_version: 'composable-v1' },
  }
  const strategy = { id: 'STR_1', status: 'active', backtest }
  const run = { id: 'RUN_1', action: 'backtest', status: 'completed', result: { backtest } }
  for (const view of [
    strategyChatView({ strategy, run, backtest }),
    boundedStrategyChatView({ strategies: [strategy], runs: [run] }),
    boundedStrategyChatView({ strategies: [strategy], runs: [run], note: 'x'.repeat(19000) }),
  ]) {
    const result = losslessJson(view)
    assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
  }
  assert.deepEqual(losslessJson({ rows: [undefined, null, 0, false], optional: undefined }), {
    rows: [null, null, 0, false],
  })
})
test('聊天精简策略列表仍区分跟踪、风险警示与等级，不附带进化长文', () => {
  const strategies = [
    { id: 'A', status: 'active', evolve: { state: 'watch', tier: 2, note: 'x'.repeat(19000) } },
    { id: 'B', status: 'active', evolve: { state: 'active', tier: 2 } },
    { id: 'C', status: 'candidate' },
  ]
  const view = boundedStrategyChatView({ strategies })
  assert.equal(view.truncated, true)
  assert.equal(view.strategies[0].status, 'active')
  assert.deepEqual(view.strategies[0].evolve, { state: 'watch', tier: 2 })
  assert.deepEqual(view.strategies[1].evolve, { state: 'active', tier: 2 })
  assert.equal(view.strategies[2].evolve, undefined)
})
test('聊天查询与页面使用同一进化记录接口，保留分页和筛选且不发起确认', async () => {
  const previous = globalThis.fetch
  const query = { strategy_id: 'STR_test', evolution_page: 2, changes_only: true }
  const response = {
    page: 2,
    total: 100,
    changed_total: 4,
    events: [{ id: 'latest', changed: true }],
  }
  const seen: any[] = []
  globalThis.fetch = async (url: any, init: any) => {
    seen.push([String(url), JSON.parse(init.body)])
    return Response.json(response)
  }
  try {
    const tool = createStrategyTools('http://127.0.0.1:18840', 'fixture').find(
      (x) => x.name === 'read_strategy_records',
    ) as any
    const exec = {
      agent: { session: { id: 'chat' } },
      callId: 'read-page',
      signal: new AbortController().signal,
    }
    assert.equal(tool.parameters.properties.evolution_page.minimum, 1)
    assert.equal(tool.parameters.properties.changes_only.type, 'boolean')
    assert.deepEqual(await tool.execute(query, exec), response)
    await assert.rejects(tool.execute({ ...query, principal: 'other' }, exec))
    await assert.rejects(tool.execute({ ...query, chat_session_id: 'forged' }, exec))
    assert.deepEqual(seen, [
      ['http://127.0.0.1:18840/strategies/query', { ...query, chat_session_id: 'chat' }],
    ])
  } finally {
    globalThis.fetch = previous
  }
})
test('策略持仓摘要只计算实际持有，不把空仓监控行算成持仓', () => {
  assert.equal(heldPositionCount([{ status: 'flat' }, { status: 'holding' }]), 1)
  assert.equal(heldPositionCount([]), 0)
  assert.equal(heldPositionCount(), 0)
})
test('策略工具暴露模拟持仓、买卖通知和自进化通知的明确开关与操作', () => {
  const tools = createStrategyTools('http://127.0.0.1:18840', 'fixture')
  const manage = tools.find((x) => x.name === 'manage_strategy') as any
  assert.ok(manage.parameters.properties.action.enum.includes('signal_policy'))
  assert.ok(manage.parameters.properties.action.enum.includes('delete'))
  assert.equal(manage.parameters.properties.payload.properties.paper_trade.type, 'boolean')
  assert.equal(manage.parameters.properties.payload.properties.signal_notifications.type, 'boolean')
  assert.equal(
    manage.parameters.properties.payload.properties.evolution_notifications.type,
    'boolean',
  )
  assert.equal(manage.parameters.properties.payload.properties.auto_apply_evolution.type, 'boolean')
  assert.equal(
    manage.parameters.properties.payload.properties.asset_pool.properties.top_n.maximum,
    10,
  )
  assert.equal(manage.parameters.properties.payload.properties.securities.maxItems, 300)
  assert.ok(manage.parameters.properties.payload.properties.kind.enum.includes('composable'))
  assert.equal(
    manage.parameters.properties.payload.properties.universe.properties.name.maxLength,
    40,
  )
  const conditional = JSON.stringify(manage.parameters.properties.payload.allOf)
  assert.match(conditional, /volume_breakout/)
  assert.match(conditional, /vol_mult/)
  assert.match(manage.description, /不修改真实持仓/)
})
test('可组合规则参数列出六项必填、退出和执行格式，内置与已安装策略包仍独立', () => {
  const tool = createStrategyTools('http://127.0.0.1:18840', 'fixture').find(
    (x) => x.name === 'manage_strategy',
  ) as any
  const payload = tool.parameters.properties.payload
  const rule = payload.properties.rule
  assert.equal(payload.properties.lookback_days.maximum, 2557)
  assert.deepEqual(rule.required, [
    'version',
    'timeframe',
    'parameters',
    'signal',
    'exits',
    'execution',
  ])
  assert.equal(rule.additionalProperties, false)
  assert.deepEqual(rule.properties.timeframe.enum, ['1m', '5m', '15m', '30m', '60m', '1d'])
  assert.deepEqual(rule.properties.parameters.additionalProperties.required, [
    'default',
    'min',
    'max',
    'step',
  ])
  assert.ok(rule.properties.signal.properties.op.enum.includes('cross_above'))
  assert.deepEqual(rule.properties.exits.items.required, ['id', 'when', 'fill'])
  assert.deepEqual(rule.properties.execution.required, [
    'entry_fill',
    'allow_fractional',
    'commission_bps',
    'sell_tax_bps',
    'slippage_bps',
  ])
  const conditional = payload.allOf.find(
    (part: any) => part.if.properties.kind?.const === 'composable',
  )
  assert.ok(conditional.then.required.includes('rule'))
  assert.ok(!payload.required?.includes('rule'))
  assert.deepEqual(payload.properties.plugin.required, ['package_id'])
})

test('预览校验失败给出具体字段，只有提交结果未知才要求查回执，任何错误都不重放', async (t) => {
  const previous = globalThis.fetch
  t.after(() => {
    globalThis.fetch = previous
  })
  const exec = {
    agent: { session: { id: 'chat' } },
    callId: 'one',
    signal: new AbortController().signal,
  }
  const input = { action: 'create', payload: { kind: 'composable' } }
  const cases = [
    ['prepare', 400, 'invalid_request'],
    ['prepare', 409, 'conflict'],
    ['prepare', 403, 'forbidden'],
    ['prepare', 404, 'not_found'],
    ['prepare', 500, 'unavailable'],
    ['prepare', 0, 'unavailable'],
    ['prepare', 200, 'unavailable'],
    ['prepare', -1, 'unavailable'],
    ['commit', 400, 'invalid_request'],
    ['commit', 409, 'conflict'],
    ['commit', 500, 'unconfirmed'],
    ['commit', 0, 'unconfirmed'],
    ['commit', -1, 'unconfirmed'],
    ['commit', 200, 'unconfirmed'],
  ] as const
  for (const [phase, code, status] of cases) {
    const seen: string[] = []
    globalThis.fetch = async (url: any) => {
      const step = new URL(url).pathname.split('/').at(-1)!
      seen.push(step)
      if (step !== phase) return Response.json({ preview_id: 'id', summary: '预览' })
      if (code === 0) throw Error('network')
      if (code === -1) return new Response('bad json')
      return Response.json(
        { error: status, detail: '缺少必填字段 rule.exits[0].fill' },
        { status: code },
      )
    }
    const tool = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => {
      seen.push('ask')
      return approved
    }).find((x) => x.name === 'manage_strategy') as any
    const result = await tool.execute(input, exec)
    assert.equal(result.status, status, phase + ' ' + code)
    assert.equal(result.phase, phase)
    const checkReceipt = status === 'unconfirmed' || (status === 'conflict' && phase === 'commit')
    assert.equal('request_key' in result, checkReceipt)
    if (checkReceipt) assert.match(result.guidance, /read_strategy_records/)
    if (code === 400) {
      assert.match(result.error, /rule\.exits\[0\]\.fill/)
      assert.doesNotMatch(result.guidance, /查.*回执/)
    }
    assert.deepEqual(seen, phase === 'prepare' ? ['prepare'] : ['prepare', 'ask', 'commit'])
  }
  const absent = createStrategyTools('http://127.0.0.1:18840', 'fixture').find(
    (x) => x.name === 'manage_strategy',
  ) as any
  const result = await absent.execute(input, exec)
  assert.equal(result.status, 'unavailable')
  assert.equal('request_key' in result, false)
})
test('任意板块名称经同一聊天入口解析，保留来源且失败不伪装成提交未知', async () => {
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
    const read = createStrategyTools('http://127.0.0.1:18840', 'fixture').find(
      (x) => x.name === 'read_strategy_records',
    ) as any
    for (const name of ['光伏板块', 'CPO板块', '航天板块']) {
      const result = (await read.execute({ universe_name: name }, exec)) as any
      assert.equal(result.universe.query, name)
    }
    assert.deepEqual(
      seen.map((item) => item.body.universe_name),
      ['光伏板块', 'CPO板块', '航天板块'],
    )
    await assert.rejects(read.execute({ universe_as_of: '2024-05-20' }, exec))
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
    })).find((x) => x.name === 'manage_strategy') as any
    assert.equal(
      ((await cancel.execute({ action: 'create', payload: {} }, exec)) as any).status,
      'cancelled',
    )
    assert.equal(seen.length, 1)
    assert.equal(seen[0].body.session_id, 'trusted-session')
    const ok = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => approved).find(
      (x) => x.name === 'manage_strategy',
    ) as any
    await ok.execute({ action: 'create', payload: {} }, exec)
    assert.equal(seen.length, 3)
    assert.ok(seen[2].url.endsWith('/commit'))
    assert.equal(seen[2].body.chat_session_id, seen[2].body.session_id)
    assert.equal(seen[1].body.request_key, seen[2].body.request_key)
    await assert.rejects(ok.execute({ action: 'create', payload: {}, session_id: 'forged' }, exec))
    assert.equal(seen.length, 3)
    seen.length = 0
    globalThis.fetch = async (url: any, init: any) => {
      seen.push({ url: String(url), body: JSON.parse(init.body) })
      return Response.json(
        String(url).endsWith('/prepare')
          ? {
              preview_id: 'private-preview',
              request_key: 'unused',
              summary: '受控策略范围',
              source_plan: { ready: true, grants: [{ connection_id: 'sina_tencent' }] },
            }
          : { run: { status: 'completed' } },
      )
    }
    const extra = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => ({
      answers: [
        { id: 'strategy-confirm', selected: ['确认执行'] },
        { id: 'strategy-sources', selected: ['同时确认来源和权限'] },
        { id: 'strategy-sources', selected: ['只保存策略'] },
      ],
    })).find((x) => x.name === 'manage_strategy') as any
    assert.equal(
      ((await extra.execute({ action: 'create', payload: {} }, exec)) as any).status,
      'cancelled',
    )
    assert.equal(seen.length, 1)
    const saveOnly = createStrategyTools('http://127.0.0.1:18840', 'fixture', async () => ({
      answers: [
        { id: 'strategy-confirm', selected: ['确认执行'] },
        { id: 'strategy-sources', selected: ['只保存策略'] },
      ],
    })).find((x) => x.name === 'manage_strategy') as any
    await saveOnly.execute({ action: 'create', payload: {} }, exec)
    assert.equal(seen.at(-1).body.bind_sources, false)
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

test('聊天策略结果有界且保留身份/版本/费用/同标的对照', () => {
  const part = {
    summary: { n_evaluated: 2, portfolio: { portfolio_return_pct: 1 } },
    fees: 3,
    curve: { nav: Array(1000).fill(1) },
    per_symbol: { x: { ledger: Array(1000).fill(1) } },
  }
  const report = {
    definition_version: 2,
    costs: { commission_bps: 5 },
    gross: { in: part, out: part },
    net: { in: part, out: part },
    buy_and_hold: { gross: { in: part, out: part }, net: { in: part, out: part } },
    cost_sensitivity: [],
    sources: [{ sha256: 'abc', volume_unit: 'unknown' }],
  }
  const full = { strategy: { securities: [{ instrument_key: 'SSE:513180' }] }, backtest: report }
  const chat = strategyChatView(full)
  assert.equal(chat.strategy.securities[0].instrument_key, 'SSE:513180')
  assert.equal(chat.backtest.net.out.fees, 3)
  assert.equal(chat.backtest.buy_and_hold.net.out.summary.portfolio.portfolio_return_pct, 1)
  assert.equal(chat.backtest.sources[0].volume_unit, 'unknown')
  assert.equal(chat.backtest.gross.out.curve, undefined)
  assert.equal(full.backtest.gross.out.curve.nav.length, 1000)
})
