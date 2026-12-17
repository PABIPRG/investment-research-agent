import assert from 'node:assert/strict'
import test from 'node:test'
import {
  adjustmentExplanation,
  type Adjustment,
} from '../product/ui/strategies/strategy-adjustment.js'
import {
  operationSummary,
  marketCoverage,
  marketWindow,
} from '../product/ui/strategies/strategy-run.js'
import { backtestRecordState, ruleExplanation } from '../product/ui/strategies/strategy-records.js'
import { type Run, type Strategy } from '../product/ui/strategies/model.js'
import { resultNotice } from '../product/ui/strategies/strategy-notice.js'

const recovery: Adjustment = {
  sid: 's',
  type: 'promote',
  from: 'watch',
  to: 'active',
  fitness: { nav: 1.05, absolute: { promote_nav: 1.03 } },
}
const warning: Adjustment = {
  sid: 's',
  type: 'demote',
  fitness: { nav: 0.94, absolute: { demote_nav: 0.95 } },
}
const run = (action: string, patch: Record<string, unknown> = {}, status = 'completed'): Run => ({
  id: action,
  action,
  status,
  strategy_id: 's',
  created_at: 1,
  updated_at: 1,
  evidence: [],
  result: {
    evolution: { preview_token: 'ref', actions: [warning], applied: action === 'apply', ...patch },
  },
})

test('建议用本次评估的实际收益、当时的门槛和后果，不能默认当前已解除', () => {
  const copy = adjustmentExplanation(recovery)
  assert.match(copy.why, /5%.*3%/)
  assert.match(copy.impact, /跟踪/)
  assert.doesNotMatch(copy.impact, /升级|已解除/)
  const other = adjustmentExplanation({
    ...recovery,
    fitness: { nav: 1.05, absolute: { promote_nav: 1.045 } },
  })
  assert.match(other.why, /4.5%/)
  assert.doesNotMatch(adjustmentExplanation({ ...recovery, fitness: undefined }).why, /\d|NaN/)
  assert.match(adjustmentExplanation(warning).why, /亏损 6%.*5%/)
  assert.match(
    adjustmentExplanation({
      type: 'retire',
      reason: '平仓胜率 20% < 30%（已平 5 笔），影子表现不可靠',
    }).why,
    /20%.*30%/,
  )
  assert.doesNotMatch(
    adjustmentExplanation({ type: 'retire', stagnant: true, fitness: { nav: 1.02 } }).why,
    /亏损/,
  )
  assert.match(adjustmentExplanation({ type: 'mutate', name: '新动量' }).impact, /回测/)
})
test('早先的评估只描述当时建议，已生效必须有同一建议的成功记录', () => {
  const evaluated = run('evolve'),
    applied = run('apply')
  const sent = operationSummary(evaluated, 's', [evaluated, applied])
  assert.match(sent.title, /建议添加风险警示/)
  assert.match(sent.detail, /后来.*生效/)
  assert.match(operationSummary(applied, 's', [applied]).title, /已添加风险警示/)
  for (const another of [
    run('apply', { preview_token: 'other' }),
    run('apply', {}, 'failed'),
    run('apply', { applied: false }),
    run('apply', { actions: [{ ...warning, sid: 'other' }] }),
  ]) {
    const earlier = operationSummary(evaluated, 's', [evaluated, another])
    assert.doesNotMatch(earlier.title + earlier.detail, /已生效|已经生效|等你|尚未应用|待确认/)
  }
  const auto = run('evolve')
  auto.result.evolution_auto_apply = { applied: true }
  assert.match(operationSummary(auto, 's', [auto]).title, /自动.*添加风险警示/)
  assert.doesNotMatch(
    operationSummary(run('apply', {}, 'cancelled'), 's', []).title,
    /已停止|已添加/,
  )
})
test('全池记录只解释本策略的变化，子策略不会继承原策略的评估', () => {
  const group = run('apply', {
    actions: [warning, { type: 'mutate', parent: 'other', sid: 'child', name: '新动量' }],
  })
  assert.doesNotMatch(operationSummary(group, 's', [group]).title, /新策略/)
  assert.match(operationSummary(group, 'other', [group]).title, /生成/)
  assert.match(operationSummary(group, 'child', [group]).title, /生成|创建/)
  assert.doesNotMatch(operationSummary(group, 'child', [group]).title, /警示/)
})
test('组合衍生能识别旧格式的两个来源，全体评估不会把已停止的策略写成继续跟踪', () => {
  const child = adjustmentExplanation({ type: 'mutate', parent: 'a', parent_b: 'b', name: '组合' })
  assert.equal(child.label, '组合生成新策略')
  assert.match(child.why, /一条策略.*另一条策略/)
  for (const action of ['apply', 'evolve']) {
    const empty = run(action, { actions: [] })
    empty.strategy_id = 'strategy_pool'
    const copy = operationSummary(empty, 'stopped', [empty])
    assert.doesNotMatch(copy.title + copy.detail, /继续跟踪|已添加|已停止/)
    assert.match(copy.title, action === 'apply' ? /调整/ : /评估/)
  }
})
test('缺少历史报告和交易日历时不编造结论或假设行情完整', () => {
  assert.equal(marketWindow({}), '')
  assert.equal(marketWindow({ bars: 8 }), '共 8 天。')
  assert.equal(
    marketWindow({ actual_window: ['2026-02-04', '2026-02-05'], bars: 2 }),
    '2026-02-04 至 2026-02-05，共 2 天。',
  )
  assert.match(marketCoverage({ status: 'unknown', missing_sessions: [] }), /无法|不确定/)
  assert.doesNotMatch(marketCoverage({ status: 'unknown', missing_sessions: [] }), /缺少 0|无缺失/)
  const s: Strategy = {
    id: 'bank',
    name: '银行动量',
    revision: 1,
    backtest: {},
    updated_at: '',
    symbols: ['000001'],
    kind: 'momentum',
    params: { n: 8 },
    status: 'active',
    verification_status: 'not_passed',
    securities: [{ code: '000001', name: '平安银行' }],
  }
  assert.match(backtestRecordState(s).label, /未达标/)
  assert.match(
    backtestRecordState({ ...s, verification_status: 'insufficient' }).label,
    /不足|不够/,
  )
  assert.match(ruleExplanation(s), /8 个交易日前.*高.*持有.*空仓/)
  assert.doesNotMatch(ruleExplanation({ ...s, plugin_ref: { package_id: 'p' } }), /8 个交易日前/)
  assert.doesNotMatch(
    ruleExplanation({
      ...s,
      asset_pool: { top_n: 2, rebalance_days: 8, ranking_days: 14, weighting: 'equal' },
    }),
    /否则空仓/,
  )
})
test('模拟买卖混合时不把全部记录归到第一笔方向，不对通知送达下结论', () => {
  const message = resultNotice(
    { run: { status: 'completed' }, signal_loop: { signals: [{ side: 'buy' }, { side: 'sell' }] } },
    'shadow',
  )
  assert.match(message, /买入 1.*卖出 1/)
  assert.doesNotMatch(message, /送达|已发送/)
  assert.doesNotMatch(resultNotice({ run: { status: 'interrupted' } }, 'apply'), /保持不变|已生效/)
})
