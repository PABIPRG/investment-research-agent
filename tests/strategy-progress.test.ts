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
import { backgroundHold } from '../product/ui/strategies/strategy-recover.js'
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
test('risk is a tracking tag, retired and unknown strategies never inherit it', () => {
  const strategies = [
    strategy({ evolve: { state: 'watch' } }),
    strategy({ id: 'tier', evolve: { tier: 2 } }),
    strategy({ id: 'manual', status: 'retired', evolve: { state: 'watch' } }),
    strategy({ id: 'retired', evolve: { state: 'retired' } }),
    strategy({ id: 'rejected', status: 'rejected' }),
    strategy({ id: 'unknown', status: 'unknown' }),
  ]
  const items = strategyInventory(view({ strategies }))
  assert.deepEqual(
    items.map((i) => i.band),
    ['tracking', 'tracking', 'stopped', 'stopped', 'rejected', 'unknown'],
  )
  assert.equal(items[0].statusText, '保留原来的模拟记录，继续跟踪')
  assert.equal(items[1].statusText, '已升级，继续模拟跟踪')
  assert.match(items[2].statusText, /手动/)
  assert.match(items[3].statusText, /淘汰/)
  assert.deepEqual(
    items.map((i) => i.riskWarning),
    [true, false, false, false, false, false],
  )
  assert.equal(filterStrategyInventory(items, 'tracking', '平安银行').length, 2)
  assert.deepEqual(filterStrategyInventory(items, 'tracking', '风险警示'), [items[0]])
})
test('a complete strategy ID finds the same family from any generation before filtering by state', () => {
  const root = strategy({ status: 'retired' })
  const child = strategy({ id: 'strat-child', mutated_from: root.id })
  const sibling = strategy({ id: 'strat-sibling', mutated_from: root.id })
  const leaf = strategy({ id: 'strat-leaf', mutated_from: child.id, status: 'candidate' })
  const other = strategy({ id: 'STR_unrelated', name: 'strat-leaf' })
  const strategies = [leaf, sibling, other, root, child]
  const items = strategyInventory(view({ strategies }))
  const family = [items[0], items[1], items[3], items[4]]
  for (const member of family) {
    const query = '  ' + member.strategy.id.toUpperCase() + '  '
    assert.deepEqual(filterStrategyInventory(items, 'all', query), family)
  }
  assert.deepEqual(filterStrategyInventory(items, 'tracking', leaf.id), [items[1], items[4]])
  assert.deepEqual(filterStrategyInventory(items, 'stopped', child.id), [items[3]])
  assert.deepEqual(filterStrategyInventory(items, 'all', other.id), [items[2]])
})
test('family search follows both recombination parents and terminates on cycles or missing records', () => {
  const strategies = [
    strategy({ id: 'a', mutated_from: 'b' }),
    strategy({ id: 'b', mutated_from: 'a' }),
    strategy({ id: 'cross', mutated_from: 'a', gene: { meta: { parent_a: 'a', parent_b: 'c' } } }),
    strategy({ id: 'c', mutated_from: 'missing' }),
    strategy({ id: 'd', gene: { meta: { parent_a: 'c' } } }),
    strategy({ id: 'unrelated' }),
  ]
  const items = strategyInventory(view({ strategies }))
  for (const id of ['a', 'cross', 'd']) {
    assert.deepEqual(filterStrategyInventory(items, 'all', id), items.slice(0, 5))
  }
  assert.deepEqual(filterStrategyInventory(items, 'all', 'missing'), [])
})
test('text and security searches remain scoped to individually matching rows', () => {
  const root = strategy({
    name: '恒生科技华夏',
    securities: [{ code: '513180', name: '恒生科技ETF华夏' }],
  })
  const child = strategy({ id: 'strat-513180', mutated_from: root.id })
  const items = strategyInventory(view({ strategies: [root, child] }))
  for (const query of ['恒生科技华夏', '513180', 'etf']) {
    assert.deepEqual(filterStrategyInventory(items, 'all', query), [items[0]])
  }
  assert.deepEqual(filterStrategyInventory(items, 'all', '银行动量'), [items[1]])
  assert.deepEqual(filterStrategyInventory(items, 'all', '  '), items)
})
test('fixed baskets and dynamic pools with identical securities have distinct searchable types', () => {
  const securities = [
    { name: '平安银行', code: '000001' },
    { name: '贵州茅台', code: '600519' },
  ]
  const fixed = strategy({ securities, symbols: securities.map((s) => s.code) })
  const pool = {
    ...fixed,
    id: 'STR_pool',
    asset_pool: { top_n: 1, rebalance_days: 7, ranking_days: 20, weighting: 'equal' as const },
  }
  const items = strategyInventory(view({ strategies: [fixed, pool] }))
  assert.deepEqual(
    items.map((item) => item.strategyType),
    ['固定篮子', '动态资产池'],
  )
  assert.deepEqual(filterStrategyInventory(items, 'all', '固定篮子'), [items[0]])
  assert.deepEqual(filterStrategyInventory(items, 'all', '动态资产池'), [items[1]])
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
  assert.equal(item.band, 'tracking')
  assert.ok(item.riskWarning)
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
test('后台摘要按入选策略的实际状态说明暂停原因，未加入计划时不提示绑定', () => {
  const plan: any = { enabled: true, source_status: 'waiting_for_binding', source_members: {} }
  assert.equal(backgroundHold(plan)?.label, '等待加入策略')
  plan.source_members = { a: 'waiting_for_binding' }
  assert.equal(backgroundHold(plan)?.label, '尚未确认资料源')
  plan.source_issues = { a: { status: 'missing_permission' } }
  assert.equal(backgroundHold(plan)?.label, '缺少使用权限')
  plan.source_members.a = 'blocked'
  assert.equal(backgroundHold(plan)?.label, '资料源不可用')
  plan.source_members.a = 'waiting_for_binding'
  plan.source_issues.a.status = 'unavailable'
  assert.equal(backgroundHold(plan)?.label, '资料源不可用')
  assert.equal(backgroundHold({ ...plan, enabled: false }), undefined)
  assert.equal(backgroundHold({ ...plan, source_status: undefined }), undefined)
})
test('broken agreements and unrecommendable sources do not offer batch grant recovery', () => {
  const s = strategy()
  const automation: any = {
    enabled: true,
    strategy_ids: [s.id],
    actions: ['backtest'],
    source_issues: {
      [s.id]: { status: 'unavailable', recover: 'manage', reason: '约定的来源不可用' },
    },
  }
  const managed = strategyInventory(view({ strategies: [s], automation }))[0]
  assert.equal(managed.sourceAction, 'switch')
  assert.equal(managed.nextLabel, '切换来源')
  automation.source_issues[s.id] = {
    status: 'missing_permission',
    recover: 'configure',
    reason: '现有来源缺少使用权限或已被禁止',
  }
  const configured = strategyInventory(view({ strategies: [s], automation }))[0]
  assert.equal(configured.sourceAction, 'switch')
  assert.equal(configured.nextLabel, '配置来源')
  automation.source_issues[s.id] = {
    status: 'unbound',
    recover: 'bind',
    reason: '尚未确认资料源',
  }
  const unbound = strategyInventory(view({ strategies: [s], automation }))[0]
  assert.equal(unbound.sourceAction, 'bind')
  const running = strategyInventory(
    view({
      strategies: [s],
      automation: {
        ...automation,
        source_issues: {
          [s.id]: { status: 'unavailable', recover: 'manage', reason: '约定的来源不可用' },
        },
      },
      background_jobs: [{ strategy_id: s.id, action: 'backtest', status: 'pending' } as any],
    }),
  )[0]
  assert.equal(running.nextAction, 'switch')
  assert.equal(running.nextLabel, '切换来源')
})
test('unbound strategies keep manual backtests but never offer an evaluation or a shadow run', () => {
  const s = strategy()
  for (const enabled of [true, false]) {
    const automation: any = {
      enabled,
      source_status: 'waiting_for_binding',
      strategy_ids: [s.id],
      actions: ['evolve'],
    }
    const [active, draft] = strategyInventory(
      view({
        strategies: [s, strategy({ id: 'draft', status: 'candidate' })],
        automation,
      }),
    )
    assert.equal(active.nextAction, enabled ? 'bind' : 'enable')
    assert.equal(active.stateLabel, enabled ? '尚未确认资料源' : '后台验证已关闭')
    assert.match(active.statusText, /暂停/)
    assert.equal(draft.nextAction, enabled ? 'bind' : 'enable')
  }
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
    assert.equal(item.statusText, '建议升级，等你决定')
    assert.equal(item.band, 'tracking')
    assert.equal(item.riskWarning, evolve.state === 'watch')
    assert.equal(item.upgraded, evolve.tier === 2)
    const running = strategyInventory({
      ...v,
      background_jobs: [{ strategy_id: s.id, action: 'shadow', status: 'running' } as any],
    })[0]
    assert.match(running.statusText, /正在更新模拟跟踪/)
    assert.equal(running.nextAction, 'records')
  }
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
    assert.match(state.missing, /只留下了结论/)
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

test('only the saved lifecycle selects a node. A proposal never changes the graph', async () => {
  const { strategyRoute, routeLabels, routeTransitions } = await import(
    '../product/ui/strategies/strategy-route.js'
  )
  assert.deepEqual(Object.values(routeLabels), ['待回测', '跟踪中', '已停止'])
  assert.deepEqual(routeTransitions, {
    backtest: '完成回测',
    evolution: '持续进化',
    stop: '淘汰或手动停止',
  })
  for (const [overrides, current] of [
    [{ status: 'candidate', mutated_from: 'parent' }, 'candidate'],
    [{ verification_status: 'not_passed' }, 'tracking'],
    [{ evolve: { tier: 2, state: 'active' } }, 'tracking'],
    [{ evolve: { state: 'watch' } }, 'tracking'],
    [{ status: 'retired', evolve: { state: 'retired' } }, 'stopped'],
    [{ status: 'rejected' }, undefined],
    [{ status: 'unknown' }, undefined],
  ] as const) {
    const s = strategy(overrides)
    for (const status of ['pending', 'expired', 'stale']) {
      const v = view({
        strategies: [s],
        preview: {
          strategy_id: s.id,
          preview_token: 'x',
          valid: status === 'pending',
          preview_status: status,
          actions: [{ type: 'retire', sid: s.id }],
        },
      })
      assert.equal(strategyRoute(strategyInventory(v)[0]), current)
    }
  }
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
    assert.equal(current.statusText, status === 'expired' ? '建议已过期' : '评估数据有变化')
    assert.equal(item(status, {}, { sid: 'other' }).nextAction, 'records')
    assert.equal(item(status, { strategies: [{ ...s, status: 'retired' }] }).nextAction, 'records')
    assert.equal(
      item(status, { strategies: [{ ...s, status: 'candidate' }] }).nextAction,
      'backtest',
    )
    assert.equal(
      item(status, { runs: [{ strategy_id: s.id, action: 'evolve', status: 'running' } as any] })
        .nextLabel,
      '查看进度',
    )
  }
  assert.equal(item('unknown').nextAction, 'records')
  assert.equal(item('applied').nextAction, 'records')
})
test('evolution summaries distinguish receipt outcomes and only describe children in this event', async () => {
  const { evolutionCopy, recentEvolution } = await import(
    '../product/ui/strategies/strategy-evolution.js'
  )
  const record = {
    id: 'run',
    action: 'evolve',
    status: 'completed',
    changed: true,
    automatic: true,
    created_at: 1,
    actions: [{ type: 'demote', nav: 0.94, sid: 'STR_parent' }],
  }
  const active = strategy({ evolve: { state: 'watch' } })
  const v = view({ strategies: [active] })
  const item = strategyInventory(v)[0]
  assert.equal(recentEvolution(item, record, true), '模拟亏损 6%，继续按原计划跟踪。')
  assert.equal(recentEvolution(item, record, false), '模拟亏损 6%，继续模拟跟踪。')
  assert.doesNotMatch(recentEvolution(item, undefined, false), /6%|推荐|一级|二级/)
  assert.match(evolutionCopy({ ...record, status: 'failed', changed: false }).title, /未完成/)
  assert.match(evolutionCopy({ ...record, changed: false }).title, /没有生效/)
  const upgrade = {
    ...record,
    actions: [
      { type: 'promote', from: 'tier1', to: 'tier2', nav: 1.04 },
      { type: 'mutate', sid: 'child' },
      { type: 'mutate', sid: 'other' },
    ],
  }
  assert.equal(evolutionCopy(upgrade).title, '已升级，生成了 2 条新策略')
  assert.equal(evolutionCopy({ ...upgrade, actions: [upgrade.actions[0]] }).title, '已升级')
  assert.equal(
    evolutionCopy({ ...record, actions: [{ type: 'promote', from: 'watch', to: 'active' }] }).title,
    '风险警示已解除',
  )
  assert.equal(evolutionCopy({ ...record, actions: [], changed: false }).title, '这次没有调整')
  assert.equal(
    evolutionCopy({ ...record, actions: [{ type: 'retire' }] }).title,
    '已被淘汰，停止跟踪',
  )
})
test('family uses recorded parent links, survives missing records and breaks cycles', async () => {
  const { strategyFamily, ruleChange } = await import('../product/ui/strategies/strategy-family.js')
  const parent = strategy({ id: 'a', params: { n: 5 } })
  const child = strategy({ id: 'b', params: { n: 10 }, mutated_from: 'a' })
  const other = strategy({ id: 'x' })
  const grandchild = strategy({
    id: 'c',
    kind: 'breakout',
    params: { n: 30 },
    mutated_from: 'b',
    gene: { meta: { parent_b: 'x' } },
  })
  const all = [parent, child, grandchild, other]
  assert.equal(strategyFamily(all, grandchild).root.id, 'a')
  assert.equal(strategyFamily(all, other).children.get('x')?.[0].id, 'c')
  assert.equal(strategyFamily([child], child).missingParent, true)
  assert.equal(ruleChange(parent, child), '把对比时间从 5 天改成 10 天。')
  assert.match(ruleChange(child, grandchild), /30 天/)
  const cycle = strategyFamily([{ ...parent, mutated_from: 'c' }, child, grandchild], child)
  assert.equal(cycle.incomplete, true)
  assert.equal([...cycle.children.values()].flat().length, 2)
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

test('warning follows confirmed data, including a pending or expired recovery', async () => {
  const { adjustmentNotice } = await import('../product/ui/strategies/strategy-preview.js')
  const s = strategy({ evolve: { state: 'watch', tier: 2 } })
  const preview = {
    strategy_id: s.id,
    preview_status: 'pending',
    valid: true,
    preview_token: 'key',
    actions: [{ sid: s.id, type: 'promote', from: 'watch', to: 'active' }],
  }
  const item = strategyInventory(view({ strategies: [s], preview }))[0]
  assert.equal(item.band, 'tracking')
  assert.equal(item.riskWarning, true)
  assert.equal(item.statusText, '建议解除风险警示，等你决定')
  assert.equal(adjustmentNotice({ actions: [{ type: 'demote' }] }), '建议添加风险警示，等你决定')
  assert.equal(
    adjustmentNotice({ actions: [{ type: 'promote', clears_warning: true }] }),
    '建议升级并解除风险警示，等你决定',
  )
  const stale = strategyInventory(
    view({ strategies: [s], preview: { ...preview, valid: false, preview_status: 'stale' } }),
  )[0]
  assert.equal(stale.riskWarning, true)
  assert.equal(stale.nextAction, 'evolve')
  const ordinary = strategy({ evolve: { state: 'active' } })
  const pending = strategyInventory(
    view({
      strategies: [ordinary],
      preview: { ...preview, actions: [{ sid: s.id, type: 'demote' }] },
      pool: {
        per_strategy: [{ strategy_id: s.id, valid_shadow_days: 5, reason: '建议添加风险警示' }],
      },
    }),
  )[0]
  assert.equal(pending.riskWarning, false)
  assert.deepEqual(filterStrategyInventory([item, pending], 'all', '风险警示'), [item])
})

test('a rebind stays out of tracking until both the new backtest and separate consent', async () => {
  const { recentEvolution } = await import('../product/ui/strategies/strategy-evolution.js')
  const s = strategy()
  const check = (phase: string, status?: string) => {
    const automation: any = {
      enabled: true,
      strategy_ids: [s.id],
      actions: ['shadow', 'backtest'],
      source_members: { [s.id]: 'ready' },
      simulation_members: { [s.id]: phase },
    }
    return strategyInventory(
      view({
        strategies: [s],
        automation,
        background_jobs: status ? [{ strategy_id: s.id, action: 'backtest', status } as any] : [],
      }),
    )[0]
  }
  const queued = check('backtest', 'pending')
  assert.equal(queued.band, 'pending')
  assert.match(queued.statusText, /等待.*回测/)
  assert.doesNotMatch(recentEvolution(queued, undefined, false), /正在运行|再跟踪/)
  assert.match(check('backtest', 'running').statusText, /正在运行回测/)
  assert.equal(check('backtest').nextAction, 'backtest')
  const confirm = check('confirm')
  assert.equal(confirm.nextLabel, '确认模拟起点')
  assert.equal(confirm.band, 'pending')
  assert.match(recentEvolution(confirm, undefined, false), /确认模拟起点/)
  assert.equal(check('active').band, 'tracking')
})

test('按当前名单跟踪的策略不能要求先回测，也不能在未约定来源时启动', () => {
  const snapshot = strategy({
    status: 'candidate',
    kind: 'composable',
    universe: {
      query: '光伏',
      canonical_name: '深证光伏',
      universe_id: 'cni:970035',
      source: '国证指数',
      source_url: '',
      as_of: '2025-07-01',
      snapshot_kind: 'current_snapshot',
      historical_backtest: false,
      future_shadow: true,
      member_count: 1,
      members_sha256: 'fixture',
      notice: '当前名单',
    },
  })
  const inventory = (status: string, current = snapshot) =>
    strategyInventory(
      view({
        strategies: [current],
        automation: {
          enabled: true,
          strategy_ids: [current.id],
          source_members: { [current.id]: status },
          simulation_members: { [current.id]: 'confirm' },
          actions: ['backtest', 'shadow'],
        } as StrategyView['automation'],
      }),
    )[0]
  const blocked = inventory('waiting_for_binding')
  assert.equal(blocked.stateLabel, '尚未确认资料源')
  assert.equal(blocked.nextAction, 'bind')
  const ready = inventory('ready')
  assert.equal(ready.stateLabel, '待确认起点')
  assert.equal(ready.nextAction, 'shadow')
  assert.doesNotMatch(ready.statusText, /先.*回测/)
  const historical = inventory('ready', {
    ...snapshot,
    status: 'active',
    universe: { ...snapshot.universe!, historical_backtest: true, future_shadow: false },
  })
  assert.equal(historical.stateLabel, '已回测')
  assert.equal(historical.nextAction, 'backtest')
  assert.doesNotMatch(historical.statusText, /确认模拟起点/)
})

test('stopped, rejected, and history-only strategies never enter source recovery', () => {
  const strategies = [
    strategy({ id: 'retired', status: 'retired' }),
    strategy({ id: 'rejected', status: 'rejected' }),
    strategy({ id: 'eliminated', evolve: { state: 'retired' } }),
    strategy({ id: 'old', universe: { historical_backtest: true, future_shadow: false } as any }),
  ]
  for (const enabled of [true, false]) {
    const automation: any = {
      enabled,
      actions: ['backtest'],
      strategy_ids: ['old'],
      source_members: { old: 'waiting_for_binding' },
      source_issues: {
        eliminated: { status: 'not_enrolled' },
        old: { status: 'unbound', recover: 'bind' },
      },
    }
    const items = strategyInventory(view({ strategies, automation }))
    assert.deepEqual(
      items.map((i) => i.sourceAction),
      Array(4).fill(undefined),
    )
    assert.deepEqual(
      items.map((i) => i.nextAction),
      ['records', 'records', 'records', 'backtest'],
    )
  }
})

import { backtestOutcome, grade, explanationFor } from '../product/ui/strategies/backtest-outcome.js'
test('历史结论独立于后台资格，失败不冒充未达标',()=>{
 const s=strategy({verification_status:'passed',backtest:{}})
 assert.equal(backtestOutcome(s,[]).verdict,'达标')
 assert.equal(backtestOutcome(s,[{strategy_id:s.id,action:'backtest',status:'failed',error:'行情不可用'} as any]).verdict,'回测失败')
 assert.equal(grade({verification_status:'passed'}),'待核实')
 assert.equal(grade({verification_status:'insufficient'}),'样本不足')
 assert.match(explanationFor({verification_status:'not_passed',out_of_sample:{n_evaluated:19,win_rate_pct:null}}),/有效胜率/)
})
