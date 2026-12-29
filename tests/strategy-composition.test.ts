import assert from 'node:assert/strict'
import test from 'node:test'
import { simulationChange, strategyBindingNotice } from '../product/source-agreements.js'
import { backtestRange, earliestBacktestStart } from '../product/ui/strategies/backtest-range.js'
import {
  buildComposableRule,
  initialComposition,
} from '../product/ui/strategies/composable-model.js'
import type { Strategy } from '../product/ui/strategies/model.js'
import { resultNotice } from '../product/ui/strategies/strategy-notice.js'
import { backtestRecordState } from '../product/ui/strategies/strategy-records.js'

test('组合条件将百分比换成比例，保留基点费用与已完成的日线条件', () => {
  const draft = initialComposition()
  draft.timeframe = '30m'
  draft.match = 'any'
  draft.conditions[0].daily = true
  draft.floorPercent = -5
  draft.commissionBps = 2.5
  draft.sellTaxBps = 5
  draft.slippageBps = 1
  const { params, rule } = buildComposableRule(draft)
  assert.equal(rule.signal.op, 'any')
  assert.deepEqual(
    rule.signal.args.map((x) => x.left.timeframe),
    ['1d', undefined],
  )
  assert.equal(params.signal_1, 1)
  assert.equal(params.signal_2, 0.03)
  assert.equal(params.exit_floor, -0.05)
  assert.deepEqual(rule.execution, {
    entry_fill: 'next_open',
    allow_fractional: true,
    commission_bps: 2.5,
    sell_tax_bps: 5,
    slippage_bps: 1,
  })
  draft.timeframe = '1d'
  draft.targetEnabled = false
  draft.targetPercent = ''
  const daily = buildComposableRule(draft)
  assert.equal('timeframe' in daily.rule.signal.args[0].left, false)
  assert.equal('target_return' in daily.params, false)
  assert.deepEqual(
    daily.rule.exits.map((x) => x.id),
    ['floor', 'time'],
  )
  draft.slippageBps = ''
  assert.throws(() => buildComposableRule(draft), /请填写数值/)
})

test('回测默认日期按北京时间，历史名单不越界，分钟策略默认落在近期区间', () => {
  const now = Date.UTC(2026, 2, 1, 16, 2)
  const minute = backtestRange({ rule: { timeframe: '30m' } } as Strategy, now)
  assert.deepEqual(minute, { start: '2026-01-18', end: '2026-03-01', max: '2026-03-01' })
  const date = backtestRange(
    { universe: { valid_from: '2025-03-04', valid_to: '2025-06-30' } } as Strategy,
    now,
  )
  assert.deepEqual(date, { start: '2025-03-04', end: '2025-06-30', max: '2025-06-30' })
})

test('最长回测按结束日倒推七年，分钟覆盖起点和名单有效期仍生效', () => {
  assert.equal(earliestBacktestStart('2024-02-29'), '2017-02-28')
  assert.equal(earliestBacktestStart('2027-03-01'), '2020-03-01')
  for (const timeframe of ['5m', '15m', '30m', '60m']) {
    const s = { rule: { timeframe } } as Strategy
    assert.equal(earliestBacktestStart('2026-12-28', s), '2020-01-02')
    assert.equal(earliestBacktestStart('2027-07-03', s), '2020-07-03')
  }
  assert.equal(
    earliestBacktestStart('2026-12-28', { rule: { timeframe: '1m' } } as Strategy),
    undefined,
  )
  assert.equal(
    earliestBacktestStart('2026-12-28', {
      universe: { valid_from: '2025-02-04' },
    } as Strategy),
    '2025-02-04',
  )
})

test('当前板块与历史名单的创建、绑定与换源说明符合各自的使用范围', () => {
  const strategy = { universe: { historical_backtest: false, future_shadow: true } } as Strategy
  const ok = { run: { status: 'completed' }, strategy }
  assert.match(resultNotice(ok, 'create'), /模拟起点/)
  const bound = resultNotice({ ...ok, source_bind: { status: 'bound' } }, 'create')
  assert.match(bound, /已确认.*资料源.*确认模拟起点/)
  assert.doesNotMatch(bound, /确认资料源和模拟起点|回测/)
  for (const historical_backtest of [false, true]) {
    const skipped = resultNotice(
      {
        ...ok,
        strategy: { universe: { historical_backtest } },
        source_bind: { status: 'changed', reason: '推荐来源已变化。' },
      },
      'create',
    )
    assert.match(skipped, /推荐来源已变化/)
    assert.doesNotMatch(skipped, /可以.*回测|确认模拟起点/)
  }
  assert.equal(backtestRecordState(strategy).label, '仅模拟跟踪')
  assert.match(strategyBindingNotice({ forward_only: true }), /正向跟踪/)
  const note = simulationChange({
    forward_only: true,
    shadow: true,
    through: '2026-04-03',
    lookback_days: 180,
  })
  assert.doesNotMatch(note, /复核|回测|180/)
  assert.match(note, /2026-04-03.*重新确认模拟起点/)
  assert.match(strategyBindingNotice({ history_only: true }), /有效期.*不能开启当前跟踪/)
  assert.match(strategyBindingNotice({ shadow: true, lookback_days: 180 }), /复核近 180 天/)
  assert.match(strategyBindingNotice({ shadow: true, lookback_days: 2557 }), /复核近 7 年/)
  assert.match(
    resultNotice({ ...ok, strategy: { universe: { historical_backtest: true } } }, 'create'),
    /有效期内回测/,
  )
})
