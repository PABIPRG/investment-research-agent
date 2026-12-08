import test from 'node:test'
import assert from 'node:assert/strict'
import {
  assetPoolRotationProgress,
  strategyEvolutionProgress,
} from '../product/ui/strategies/strategy-progress.js'
import { type Strategy, type StrategyView } from '../product/ui/strategies/model.js'

function strategy(overrides: Partial<Strategy> = {}): Strategy {
  return {
    id: 'STR_parent',
    revision: 1,
    name: '半导体趋势',
    kind: 'momentum',
    params: { n: 20 },
    securities: [{ code: '002371', name: '北方华创' }],
    symbols: ['002371'],
    status: 'active',
    verification_status: 'passed',
    backtest: {},
    updated_at: '2026-12-08T08:00:00+00:00',
    ...overrides,
  }
}

function view(overrides: Partial<StrategyView> = {}): StrategyView {
  return {
    strategies: [],
    pool: { min_days: 5, per_strategy: [] },
    attribution: { strategies: [] },
    preview: {},
    previews: {},
    state_version: 'fixture',
    runs: [],
    model_note: 'fixture',
    ...overrides,
  }
}

test('strategy evolution progress distinguishes pool days from strategy eligibility', () => {
  const current = strategy()
  const result = strategyEvolutionProgress(
    view({
      strategies: [current],
      attribution: {
        days_of_data: 5,
        strategies: [{ strategy_id: current.id, days_of_data: 2 }],
      },
      pool: {
        min_days: 5,
        per_strategy: [
          {
            strategy_id: current.id,
            valid_shadow_days: 2,
            minimum_shadow_days: 5,
            remaining_shadow_days: 3,
            reason: '本策略仅 2 个有效影子日期',
          },
        ],
      },
    }),
    current,
  )
  assert.deepEqual(
    {
      status: result.status,
      validShadowDays: result.validShadowDays,
      minimumShadowDays: result.minimumShadowDays,
      remainingShadowDays: result.remainingShadowDays,
    },
    { status: 'waiting', validShadowDays: 2, minimumShadowDays: 5, remainingShadowDays: 3 },
  )
  assert.match(result.reason, /还差 3 个交易日/)
})

test('strategy evolution progress surfaces generated derivative candidates', () => {
  const current = strategy()
  const result = strategyEvolutionProgress(
    view({
      strategies: [current],
      pool: {
        min_days: 5,
        per_strategy: [
          {
            strategy_id: current.id,
            valid_shadow_days: 5,
            minimum_shadow_days: 5,
            remaining_shadow_days: 0,
            reason: '影子净值达到升级线',
          },
        ],
      },
      previews: {
        [current.id]: {
          strategy_id: current.id,
          actions: [
            {
              type: 'mutate',
              parent: current.id,
              sid: 'STR_child',
              name: '半导体趋势 · 变体1',
            },
          ],
        },
      },
    }),
    current,
  )
  assert.equal(result.status, 'derived')
  assert.equal(result.derivativeCandidates, 1)
  assert.match(result.reason, /已生成 1 个衍生候选/)
})

test('stopped strategies do not appear to be waiting for derivative eligibility', () => {
  const current = strategy({ status: 'retired', evolve: { state: 'retired' } })
  const result = strategyEvolutionProgress(
    view({
      strategies: [current],
      attribution: { strategies: [{ strategy_id: current.id, days_of_data: 5 }] },
    }),
    current,
  )
  assert.equal(result.status, 'stopped')
  assert.match(result.reason, /不生成新的衍生候选/)
})

test('dynamic asset pools rotate at the configured common-trading-day interval', () => {
  const current = strategy({
    asset_pool: { top_n: 2, rebalance_days: 5, ranking_days: 20, weighting: 'equal' },
  })
  const waiting = assetPoolRotationProgress(view({ strategies: [current] }), current, 1)
  assert.deepEqual(waiting, { lastRebalanceDate: null, nextRotationDays: 5, selected: [] })
  const ready = assetPoolRotationProgress(
    view({
      strategies: [current],
      strategy_shadow: {
        [current.id]: {
          date: '2026-12-08',
          nav: 1.1,
          asset_pool: {
            ...current.asset_pool!,
            selected: ['002371'],
            latest_rebalance: {
              date: '2026-12-07',
              signal_date: '2026-12-04',
              selected: ['002371'],
              ranking: [{ symbol: '002371', score_pct: 3.2 }],
            },
          },
        },
      },
    }),
    current,
    6,
  )
  assert.equal(ready.lastRebalanceDate, '2026-12-07')
  assert.equal(ready.nextRotationDays, 5)
  assert.deepEqual(ready.selected, ['002371'])
})
