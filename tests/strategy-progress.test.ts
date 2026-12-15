import assert from 'node:assert/strict'
import test from 'node:test'
import {
  actionablePreview,
  assetPoolRotationProgress,
  filterStrategyInventory,
  sortStrategyInventory,
  strategyEvolutionProgress,
  strategyInventory,
} from '../product/ui/strategies/strategy-progress.js'
import { pct, type Strategy, type StrategyView } from '../product/ui/strategies/model.js'
import { strategyStopFact } from '../product/ui/strategies/strategy-records.js'
import { returnDirection } from '../product/ui/strategies/strategy-metrics.js'
const strategy = (overrides: Partial<Strategy> = {}): Strategy => ({
  id: 'STR_parent',
  revision: 1,
  name: '银行动量',
  kind: 'momentum',
  params: { n: 20 },
  securities: [{ code: '000001', name: '平安银行' }],
  symbols: ['000001'],
  status: 'active',
  verification_status: 'passed',
  backtest: {},
  updated_at: '',
  ...overrides,
})
const view = (overrides: Partial<StrategyView> = {}): StrategyView => ({
  strategies: [],
  pool: { min_days: 5, per_strategy: [] },
  attribution: { strategies: [] },
  preview: {},
  state_version: '',
  runs: [],
  model_note: '',
  ...overrides,
})
test('effective dates belong to this strategy, never pool or holdings', () => {
  const s = strategy()
  const item = strategyInventory(
    view({
      strategies: [s],
      pool: {
        min_days: 7,
        valid_shadow_days: 70,
        per_strategy: [{ strategy_id: s.id, valid_shadow_days: 2, remaining_shadow_days: 0 }],
      },
      strategy_positions: [{ strategy_id: s.id, status: 'holding' } as any],
    }),
  )[0]
  assert.equal(item.band, 'tracking')
  assert.equal(item.progress.remainingShadowDays, 5)
  assert.equal(item.nextAction, 'shadow')
  assert.equal(item.upgraded, false)
})
test('backtest classification does not stop active tracking or forbid evaluation', () => {
  for (const verification_status of ['passed', 'not_passed', 'insufficient', 'unknown']) {
    const s = strategy({ verification_status })
    const item = strategyInventory(
      view({
        strategies: [s],
        attribution: { strategies: [{ strategy_id: s.id, days_of_data: 5 }] },
      }),
    )[0]
    assert.equal(item.band, 'tracking')
    assert.equal(item.nextAction, 'evolve')
    assert.equal(item.progress.status, 'ready')
    assert.equal(item.upgraded, false)
  }
})
test('watch, upgraded, manually stopped, eliminated, rejected and unknown remain distinct', () => {
  const strategies = [
    strategy({ evolve: { state: 'watch' } }),
    strategy({ id: 'tier', evolve: { tier: 2 } }),
    strategy({ id: 'manual', status: 'retired' }),
    strategy({ id: 'retired', evolve: { state: 'retired' } }),
    strategy({ id: 'rejected', status: 'rejected' }),
    strategy({ id: 'unknown', status: 'unknown' }),
  ]
  const items = strategyInventory(view({ strategies }))
  assert.deepEqual(
    items.map((i) => i.band),
    ['watch', 'tracking', 'stopped', 'stopped', 'rejected', 'unknown'],
  )
  assert.match(items[0].statusText, /继续.*暂停推荐/)
  assert.match(items[1].statusText, /已升级/)
  assert.match(items[2].statusText, /手动/)
  assert.match(items[3].statusText, /淘汰/)
  assert.equal(filterStrategyInventory(items, 'watch', '平安银行').length, 1)
})
test('confirmation requires owned valid pending preview with actions and token', () => {
  const s = strategy({ verification_status: 'not_passed' })
  const pending = {
    strategy_id: s.id,
    valid: true,
    preview_status: 'pending',
    preview_token: 'token',
    actions: [{ type: 'demote' }],
  }
  const v = (preview: any) => view({ strategies: [s], previews: { [s.id]: preview } })
  assert.equal(actionablePreview(v(pending), s), pending)
  for (const change of [
    { strategy_id: 'pool' },
    { strategy_id: undefined },
    { valid: false },
    { preview_status: 'applied' },
    { preview_status: 'expired' },
    { actions: [] },
    { preview_token: '' },
  ])
    assert.equal(actionablePreview(v({ ...pending, ...change }), s), undefined)
  assert.equal(actionablePreview(v(pending), { ...s, status: 'retired' }), undefined)
})
test('running and confirmation are additional tasks, not lifecycle states', () => {
  const s = strategy({ evolve: { state: 'watch' } })
  const item = strategyInventory(
    view({
      strategies: [s],
      runs: [{ strategy_id: s.id, action: 'shadow', status: 'running' } as any],
    }),
  )[0]
  assert.equal(item.band, 'watch')
  assert.equal(item.nextAction, 'records')
  assert.equal(item.runningAction, 'shadow')
})
test('a derived strategy must complete its own backtest', () => {
  const parent = strategy(),
    child = strategy({ id: 'child', mutated_from: parent.id, status: 'candidate' })
  const v = view({ strategies: [parent, child] })
  assert.equal(strategyEvolutionProgress(v, parent).derivativeStrategies[0], child)
  assert.equal(strategyInventory(v)[1].nextAction, 'backtest')
})
test('only matching planned action makes manual run optional', () => {
  const s = strategy()
  const automation: any = { enabled: true, strategy_ids: [s.id], actions: ['backtest'] }
  assert.equal(strategyInventory(view({ strategies: [s], automation }))[0].nextAction, 'shadow')
  automation.actions = ['shadow']
  assert.equal(strategyInventory(view({ strategies: [s], automation }))[0].nextAction, 'records')
})
test('rotation uses its own configured interval', () => {
  const s = strategy({
    asset_pool: { top_n: 2, rebalance_days: 7, ranking_days: 20, weighting: 'equal' },
  })
  assert.equal(assetPoolRotationProgress(view(), s, 3).nextRotationDays, 5)
})

test('pending mutations are deduplicated by candidate identity and stopped never waits', () => {
  const s = strategy()
  const pending = {
    strategy_id: s.id,
    valid: true,
    preview_status: 'pending',
    preview_token: 'owned-token',
    actions: [
      { type: 'mutate', parent: s.id, sid: 'child' },
      { type: 'mutate', parent: s.id, sid: 'child' },
    ],
  }
  const v = view({
    strategies: [s],
    previews: { [s.id]: pending },
    attribution: { strategies: [{ strategy_id: s.id, days_of_data: 5 }] },
  })
  assert.equal(strategyEvolutionProgress(v, s).derivativeCandidates, 1)
  assert.equal(strategyInventory(v)[0].actionCount, 2)
  const stopped = strategy({ status: 'retired' })
  assert.equal(strategyEvolutionProgress(v, stopped).status, 'stopped')
  assert.equal(strategyInventory({ ...v, strategies: [stopped] })[0].nextAction, 'records')
})
test('rotation reads actual latest selection and date before fallback selection', () => {
  const s = strategy({
    asset_pool: { top_n: 1, rebalance_days: 7, ranking_days: 20, weighting: 'equal' },
  })
  const v = view({
    strategy_shadow: {
      [s.id]: {
        date: '2026-12-11',
        nav: 1.02,
        asset_pool: {
          ...s.asset_pool!,
          selected: ['600519'],
          latest_rebalance: {
            date: '2026-12-10',
            signal_date: '2026-12-09',
            selected: ['000001'],
            ranking: [],
          },
        },
      },
    },
  })
  assert.deepEqual(assetPoolRotationProgress(v, s, 3), {
    lastRebalanceDate: '2026-12-10',
    nextRotationDays: 5,
    selected: ['000001'],
  })
  assert.equal(strategyEvolutionProgress(view(), strategy({ status: 'unknown' })).status, 'unknown')
})

test('pending suggestions override evaluated copy without changing actual lifecycle', () => {
  for (const evolve of [
    { state: 'active', tier: 1 },
    { state: 'watch', tier: 1 },
    { state: 'active', tier: 2 },
  ]) {
    const s = strategy({ evolve })
    const v = view({
      strategies: [s],
      runs: [{ id: 'eval', strategy_id: s.id, action: 'evolve', status: 'completed' } as any],
      previews: {
        [s.id]: {
          strategy_id: s.id,
          valid: true,
          preview_status: 'pending',
          preview_token: 'token',
          actions: [{ type: 'promote' }],
        },
      },
    })
    const item = strategyInventory(v)[0]
    assert.equal(item.statusText, '建议升级，待你确认')
    assert.equal(item.band, evolve.state === 'watch' ? 'watch' : 'tracking')
    assert.equal(item.upgraded, evolve.tier === 2)
    const running = strategyInventory({
      ...v,
      background_jobs: [{ strategy_id: s.id, action: 'shadow', status: 'running' } as any],
    })[0]
    assert.match(running.statusText, /正在更新模拟跟踪/)
    assert.equal(running.nextAction, 'records')
  }
})

test('successful application replaces only matching token receipts and preserves failures', async () => {
  const { evolutionHistory } = await import('../product/ui/strategies/strategy-records.js')
  const run = (
    id: string,
    action: string,
    status: string,
    token?: string,
    applied = false,
  ): any => ({ id, action, status, result: { evolution: { preview_token: token, applied } } })
  const runs = [
    run('applied', 'apply', 'completed', 'same', true),
    run('failure', 'apply', 'failed', 'same'),
    run('generated', 'evolve', 'completed', 'same'),
    run('other', 'evolve', 'completed', 'other'),
    run('legacy', 'evolve', 'completed'),
  ]
  assert.deepEqual(
    evolutionHistory(runs).map((r) => r.id),
    ['applied', 'failure', 'other', 'legacy'],
  )
  assert.deepEqual(
    evolutionHistory(
      [
        run('generated', 'evolve', 'completed', 'pending'),
        run('failure', 'apply', 'failed', 'pending'),
      ],
      'pending',
    ).map((r) => r.id),
    ['failure'],
  )
  assert.deepEqual(
    evolutionHistory([
      run('auto', 'evolve', 'completed', 'auto', true),
      run('prior', 'evolve', 'completed', 'auto'),
    ]).map((r) => r.id),
    ['auto'],
  )
})
test('old active backtests preserve conclusions when reports are missing', async () => {
  const { backtestRecordState, strategyRuleSummary } = await import(
    '../product/ui/strategies/strategy-records.js'
  )
  for (const verification_status of ['passed', 'not_passed', 'insufficient']) {
    const state = backtestRecordState(strategy({ verification_status }))
    assert.equal(state.completed, true)
    assert.equal(state.hasReport, false)
    assert.doesNotMatch(state.label, /待回测/)
    assert.match(state.missing, /缺少详细报告/)
  }
  assert.equal(
    backtestRecordState(strategy({ status: 'candidate', verification_status: 'insufficient' }))
      .label,
    '待回测',
  )
  assert.equal(strategyRuleSummary(strategy()), '动量 · 观察 20 天')
})
test('reminder landing is scoped and manual opens have no old signal or preview', async () => {
  const { strategyReturnTab } = await import('../product/ui/strategies/strategy-return.js')
  assert.equal(strategyReturnTab({ strategy: 'a', signal: 'signal' }, 'a'), 'trades')
  assert.equal(strategyReturnTab({ strategy: 'a', preview: 'preview' }, 'a'), 'evolution')
  assert.equal(strategyReturnTab({ strategy: 'a', signal: 'signal' }, 'b'), undefined)
  assert.equal(strategyReturnTab(undefined, 'a'), undefined)
})

test('route shows current business state without assuming previous stages or inherited success', async () => {
  const { strategyRoute } = await import('../product/ui/strategies/strategy-route.js')
  for (const [overrides, current] of [
    [{ status: 'candidate', mutated_from: 'parent' }, 'candidate'],
    [{ verification_status: 'not_passed' }, 'tracking'],
    [{ evolve: { tier: 2, state: 'active' } }, 'tracking'],
    [{ evolve: { state: 'watch' } }, 'watch'],
    [{ status: 'retired', evolve: { state: 'retired' } }, 'stopped'],
    [{ status: 'rejected' }, undefined],
    [{ status: 'unknown' }, undefined],
  ] as const) {
    const s = strategy(overrides)
    const v = view({ strategies: [s] })
    const model = strategyRoute(v, strategyInventory(v)[0])
    assert.equal(model.current, current)
    assert.equal(model.applied, undefined)
  }
  const s = strategy({ status: 'retired', evolve: { state: 'active' } }),
    v = view({ strategies: [s] })
  const manual = strategyRoute(v, strategyInventory(v)[0])
  assert.equal(manual.fact, 'manual-stop')
  assert.equal(manual.applied, undefined)
})
test('pending route follows owned actions; tier promotion restores watch only as a current suggestion', async () => {
  const { strategyRoute } = await import('../product/ui/strategies/strategy-route.js')
  const model = (s: Strategy, action: any) => {
    const v = view({
      strategies: [s],
      previews: {
        [s.id]: {
          strategy_id: s.id,
          valid: true,
          preview_status: 'pending',
          preview_token: 'token',
          actions: [action],
        },
      },
    })
    return strategyRoute(v, strategyInventory(v)[0])
  }
  const s = strategy()
  assert.deepEqual(model(s, { sid: s.id, type: 'demote', from: 'active', to: 'watch' }).pending, {
    edge: 'demote',
    from: 'tracking',
    to: 'watch',
  })
  assert.deepEqual(model(s, { sid: s.id, type: 'retire', from: 'active', to: 'retired' }).pending, {
    edge: 'retire',
    from: 'tracking',
    to: 'stopped',
  })
  assert.equal(
    model(s, { sid: 'other', type: 'demote', from: 'active', to: 'watch' }).pending,
    undefined,
  )
  const promote = { sid: s.id, type: 'promote', from: 'tier1', to: 'tier2' }
  assert.equal(model(s, promote).pending, undefined)
  assert.deepEqual(model({ ...s, evolve: { state: 'watch' } }, promote).pending, {
    edge: 'restore',
    from: 'watch',
    to: 'tracking',
  })
})
test('outdated suggestions explain the missing adjustment without drawing a transition', async () => {
  const { strategyRoute } = await import('../product/ui/strategies/strategy-route.js')
  const s = strategy({ evolve: { state: 'watch' } })
  const model = (status: string, sid = s.id) => {
    const v = view({
      strategies: [s],
      preview: {
        strategy_id: s.id,
        preview_status: status,
        valid: false,
        actions: [{ sid, type: 'promote', from: 'tier1', to: 'tier2' }],
      },
    })
    return strategyRoute(v, strategyInventory(v)[0])
  }
  for (const status of ['stale', 'expired']) {
    assert.deepEqual(model(status), { current: 'watch', outdated: status })
    assert.deepEqual(model(status, 'other'), { current: 'watch' })
  }
  assert.deepEqual(model('unknown'), { current: 'watch' })
})
test('expired and stale proposals offer a new evaluation without reusing the old action', () => {
  const s = strategy({ evolve: { state: 'watch' } })
  const item = (status: string, extra: Partial<StrategyView> = {}, action = { sid: s.id }) =>
    strategyInventory(
      view({
        strategies: [s],
        automation: { enabled: true, strategy_ids: [s.id], actions: ['evolve', 'shadow'] } as any,
        attribution: { strategies: [{ strategy_id: s.id, days_of_data: 5 }] },
        preview: {
          strategy_id: s.id,
          valid: false,
          preview_status: status,
          preview_token: 'unusable',
          actions: [action],
        },
        ...extra,
      }),
    )[0]
  for (const status of ['expired', 'stale']) {
    const current = item(status)
    assert.equal(current.actionCount, 0)
    assert.equal(current.nextAction, 'evolve')
    assert.equal(current.nextLabel, '重新评估')
    assert.equal(current.statusText, status === 'expired' ? '预案已过期' : '评估依据已变化')
    assert.equal(item(status, {}, { sid: 'other' }).nextAction, 'records')
    assert.equal(item(status, { strategies: [{ ...s, status: 'retired' }] }).nextAction, 'records')
    assert.equal(
      item(status, { strategies: [{ ...s, status: 'candidate' }] }).nextAction,
      'backtest',
    )
    assert.equal(
      item(status, { runs: [{ strategy_id: s.id, action: 'evolve', status: 'running' } as any] })
        .nextLabel,
      '查看运行',
    )
  }
  assert.equal(item('unknown').nextAction, 'records')
  assert.equal(item('applied').nextAction, 'records')
})
test('applied route requires matching subject, action sid, token and successful applied result', async () => {
  const { strategyRoute } = await import('../product/ui/strategies/strategy-route.js')
  const s = strategy({ evolve: { state: 'watch' } })
  const run: any = {
    id: 'applied',
    strategy_id: s.id,
    action: 'apply',
    status: 'completed',
    result: {
      evolution: {
        preview_token: 'token',
        applied: true,
        actions: [{ sid: s.id, type: 'demote', from: 'active', to: 'watch' }],
      },
    },
  }
  const model = (r: any, record = s) => {
    const v = view({ strategies: [record], runs: [r] })
    return strategyRoute(v, strategyInventory(v)[0])
  }
  assert.deepEqual(model(run).applied, { edge: 'demote', from: 'tracking', to: 'watch' })
  for (const changed of [
    { ...run, strategy_id: 'other', subjects: ['other'] },
    { ...run, status: 'failed' },
    { ...run, result: { evolution: { ...run.result.evolution, applied: false } } },
    { ...run, result: { evolution: { ...run.result.evolution, preview_token: undefined } } },
    {
      ...run,
      result: {
        evolution: {
          ...run.result.evolution,
          actions: [{ sid: 'other', type: 'demote', from: 'active', to: 'watch' }],
        },
      },
    },
  ])
    assert.equal(model(changed).applied, undefined)
  const upgraded = strategy({ evolve: { state: 'active', tier: 2 } })
  const promotion = {
    ...run,
    result: {
      evolution: {
        ...run.result.evolution,
        actions: [{ sid: s.id, type: 'promote', from: 'tier1', to: 'tier2' }],
      },
    },
  }
  assert.equal(model(promotion, upgraded).applied, undefined)
  assert.equal(model(promotion, upgraded).fact, 'upgraded')
})
test('route connectors follow actual node edges and let both tracking and watch reach stopped', async () => {
  const { routeConnectors } = await import('../product/ui/strategies/strategy-route.js')
  const box = (x: number, y: number) => ({ x, y, width: 100, height: 38 })
  const desktop = routeConnectors(
    { candidate: box(0, 34), tracking: box(200, 34), watch: box(400, 34), stopped: box(600, 34) },
    false,
  )
  assert.match(desktop.find((p) => p.id === 'backtest')!.path, /^M 100 53 C .*200 53$/)
  assert.match(desktop.find((p) => p.id === 'demote')!.path, /^M 300 43 C .*400 43$/)
  assert.match(desktop.find((p) => p.id === 'restore')!.path, /^M 400 63 C .*300 63$/)
  assert.deepEqual(
    desktop.filter((p) => p.from).map((p) => p.from),
    ['tracking', 'watch'],
  )
  const mobile = routeConnectors(
    { candidate: box(0, 24), tracking: box(0, 98), watch: box(156, 98), stopped: box(78, 172) },
    true,
  )
  assert.match(mobile.find((p) => p.id === 'backtest')!.path, /^M 50 62 C .*50 98$/)
  assert.equal(mobile.filter((p) => p.edge === 'retire').length, 2)
  assert.ok(mobile.every((p) => p.path.includes(' C ')))
})

test('sortStrategyInventory prioritizes pending proposals and active bands stably', () => {
  const strategies = [
    strategy({ id: 'stopped', status: 'retired' }),
    strategy({ id: 'candidate', status: 'candidate' }),
    strategy({ id: 'track_a', name: 'A' }),
    strategy({ id: 'watch', evolve: { state: 'watch' } }),
    strategy({ id: 'track_b', name: 'B' }),
    strategy({ id: 'pending', name: 'P' }),
  ]
  const sorted = sortStrategyInventory(
    strategyInventory(
      view({
        strategies,
        previews: {
          pending: {
            strategy_id: 'pending',
            valid: true,
            preview_status: 'pending',
            preview_token: 'tok',
            actions: [{ sid: 'pending', type: 'demote', from: 'active', to: 'watch' }],
          },
        },
      }),
    ),
  )
  assert.deepEqual(
    sorted.map((item) => item.strategy.id),
    ['pending', 'watch', 'track_a', 'track_b', 'candidate', 'stopped'],
  )
})

test('pct formats fixed two decimals with optional sign and avoids negative zero', () => {
  assert.equal(pct(5), '5.00%')
  assert.equal(pct(5, true), '+5.00%')
  assert.equal(pct(0, true), '0.00%')
  assert.equal(pct(-0.001, true), '0.00%')
  assert.equal(pct(-6), '-6.00%')
  assert.equal(pct(-6, true), '-6.00%')
  assert.equal(pct(null, true), '—')
  assert.equal(pct(Number.NaN, true), '—')
  assert.equal(pct(Number.POSITIVE_INFINITY, true), '—')
})

test('market direction follows the displayed sign, keeping zero and missing values neutral', () => {
  for (const value of [0, -0, 0.0049, -0.0049, null, undefined, NaN, Infinity])
    assert.equal(returnDirection(value), undefined)
  for (const value of [0.005, 5, 123.45]) {
    assert.equal(returnDirection(value), 'rise')
    assert.equal(returnDirection(-value), 'fall')
    assert.match(pct(value, true), /^\+/)
    assert.match(pct(-value, true), /^-/)
  }
})

test('automated evaluation ready copy explains background evaluation when button is hidden', () => {
  const s = strategy()
  const base = view({
    strategies: [s],
    attribution: { strategies: [{ strategy_id: s.id, days_of_data: 5 }] },
  })
  assert.equal(strategyInventory(base)[0].statusText, '可以评估了')
  assert.equal(strategyInventory(base)[0].nextAction, 'evolve')
  const automated = strategyInventory({
    ...base,
    automation: { enabled: true, strategy_ids: [s.id], actions: ['evolve'] } as any,
  })[0]
  assert.equal(automated.statusText, '已满足条件，等待后台评估')
  assert.equal(automated.nextAction, 'records')
})

test('strategyStopFact distinguishes eliminated vs manual stop and never folds unknown', () => {
  assert.equal(
    strategyStopFact(strategy({ status: 'retired', evolve: { state: 'retired' } })),
    'eliminated',
  )
  assert.equal(
    strategyStopFact(strategy({ status: 'active', evolve: { state: 'retired' } })),
    'eliminated',
  )
  assert.equal(
    strategyStopFact(strategy({ status: 'retired', evolve: { state: 'active' } })),
    'manual',
  )
  assert.equal(strategyStopFact(strategy({ status: 'unknown' })), undefined)
  assert.equal(strategyStopFact(strategy({ status: 'active' })), undefined)
})

test('routeConnectors separates restore and retire labels on desktop and mobile', async () => {
  const { routeConnectors } = await import('../product/ui/strategies/strategy-route.js')
  const box = (x: number, y: number) => ({ x, y, width: 104, height: 46 })
  for (const [boxes, isMobile] of [
    [
      {
        candidate: box(0, 18),
        tracking: box(160, 18),
        watch: box(320, 18),
        stopped: box(240, 118),
      },
      false,
    ],
    [
      { candidate: box(0, 8), tracking: box(0, 92), watch: box(144, 92), stopped: box(72, 196) },
      true,
    ],
  ] as const) {
    const connectors = routeConnectors(boxes, isMobile)
    const restore = connectors.find((c) => c.id === 'restore')!
    const retire = connectors.find((c) => c.label === '评估淘汰')!
    assert.ok((retire.labelY ?? 0) - (restore.labelY ?? 0) >= 24)
  }
})
