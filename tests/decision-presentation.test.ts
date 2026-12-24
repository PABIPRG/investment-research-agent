import test from 'node:test'
import assert from 'node:assert/strict'
import { decisionPresentation } from '../product/ui/mandates/decision-presentation.js'
import type { ContactDecision, MandateView } from '../product/ui/mandates/model.js'
const current = {
  mandate: { current_revision: 3, status: 'tracking' },
  revision: { basis: {}, scope: {} },
  results: [],
  evidence: [],
  executions: [],
} as unknown as MandateView
const decision = (detail: string, state = 'unmet') =>
  ({
    decision_id: 'D1',
    mandate_revision: 1,
    detail,
    condition_result: state,
    decision: 'suppress',
    reason_code: 'no_material_change',
  }) as ContactDecision
test('指数改约后，旧提醒仍从当时的快照读取点位单位', () => {
  const history = { ...current, results: [{ job_id: 'index', stale: false,
    structured_result: { price_snapshot: { revision: 1, unit: 'point' } } }] } as unknown as MandateView
  const p = decisionPresentation(history, { ...decision('price=3490 <= 3500 -> 满足', 'met'), job_id: 'index' })
  assert.match(p.title, /点位/)
  assert.match(p.conditions[0], /3490 点.*3500 点/)
  assert.doesNotMatch(p.conditions[0], /股价|元/)
})
test('价格判断优先翻译该次持久记录，不套用当前约定或研究执行摘要', () => {
  const p = decisionPresentation(
    current,
    decision('any:unmet(price=11.72 <= 11.25 -> 不满足; price=11.72 >= 11.75 -> 不满足)'),
  )
  assert.match(p.title, /尚未/)
  assert.deepEqual(p.conditions, [
    '股价 11.72 元，未达到不高于 11.25 元的条件',
    '股价 11.72 元，未达到不低于 11.75 元的条件',
  ])
  assert.match(p.next, /无需回复/)
})
test('已触发但缺少明细不能用程序摘要填空，也不能推算触发阈值', () => {
  const p = decisionPresentation(
    current,
    decision('程序已按合格来源完成数值条件检查；未调用模型。', 'met'),
  )
  assert.equal(p.conditions.length, 0)
  assert.match(p.explanation, /缺少具体条件明细/)
  assert.doesNotMatch(p.explanation, /未调用模型/)
})
test('命中的条件保留实际方向、负数和数值，不把缺失和错误写成无需处理', () => {
  const p = decisionPresentation(current, decision('pct_change=-3.5 <= -3 -> 满足', 'met'))
  assert.deepEqual(p.conditions, ['涨跌幅 -3.5%，达到不高于 -3%的条件'])
  assert.match(decisionPresentation(current, decision('provider_failed', 'unknown')).next, /资料/)
  assert.doesNotMatch(
    decisionPresentation(current, decision('provider_failed', 'unknown')).next,
    /资料缺口/,
  )
  assert.doesNotMatch(
    decisionPresentation(current, decision('provider_failed', 'error')).next,
    /无需/,
  )
})
test('定时交付、到期与暂停状态使用实际语义，不承诺继续监控', () => {
  const d = { ...decision('', 'met'), reason_code: 'scheduled_delivery' }
  const missing = decisionPresentation(current, { ...d, detail: '定时交付按约交付本次成果' })
  assert.equal(missing.title, '本次研究结论待核对')
  assert.match(missing.explanation, /缺少这次执行的可核对研究结果/)
  assert.doesNotMatch(
    decisionPresentation(
      { ...current, mandate: { ...current.mandate, status: 'paused' } },
      decision(''),
    ).next,
    /继续跟踪/,
  )
})
test('未知公式、未知指标和部分可读公式不做局部翻译以免误述组合条件', () => {
  for (const detail of [
    'not(price=11.72 >= 11 -> 满足)',
    'custom_metric=3 > 2 -> 满足',
    'constructor=3 > 2 -> 满足',
    'all:met(price=12 >= 11 -> 满足; unknown_part)',
  ]) {
    assert.deepEqual(decisionPresentation(current, decision(detail, 'met')).conditions, [])
  }
})

test('到期提醒不要求补做模型研究，也不因为非条件判断而提示资料缺口', () => {
  const d = { ...decision('', 'unknown'), reason_code: 'due_reminder' }
  assert.doesNotMatch(decisionPresentation(current, d).next, /资料缺口/)
  assert.match(decisionPresentation(current, d).next, /提醒内容/)
})
