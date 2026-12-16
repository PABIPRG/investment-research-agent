import test from 'node:test'
import assert from 'node:assert/strict'
import {
  canSaveCondition,
  type RuleCondition,
  semanticCondition,
} from '../product/ui/mandates/contact-rule.js'

const price = { type: 'numeric', metric: 'price', operator: '>', threshold: 30 } as const
const rsi = { ...price, metric: 'rsi_14' }

test('研究范围改变时，原价格条件不能当作 RSI，切回原范围仍可继续编辑', () => {
  assert.equal(canSaveCondition(price, 'market_quote'), true)
  assert.equal(canSaveCondition(price, 'market_technical'), false)
  assert.equal(canSaveCondition(price, 'news'), false)
  assert.equal(canSaveCondition(price, 'market_quote'), true)
  assert.equal(canSaveCondition({ ...rsi, threshold: '' }, 'market_technical'), false)
  assert.equal(canSaveCondition({ ...rsi, threshold: 0 }, 'market_technical'), true)
  assert.equal(canSaveCondition({ ...rsi, threshold: NaN }, 'market_technical'), false)
})

test('组合条件里的每个数值指标都必须匹配新范围，语义和定时规则无需替换', () => {
  const compound: RuleCondition = {
    type: 'all',
    conditions: [semanticCondition, { type: 'any', conditions: [semanticCondition, price] }],
  }
  assert.equal(canSaveCondition(compound, 'market_technical'), false)
  assert.equal(canSaveCondition(compound, 'market_quote'), true)
  assert.equal(canSaveCondition(semanticCondition, 'news'), true)
  assert.equal(canSaveCondition(undefined, 'market_brief'), true)
})

test('行情快照与行情量价指标的涨跌字段不同，保留已支持的快照条件', () => {
  const delta = { ...price, metric: 'change_percent' }
  assert.equal(canSaveCondition(delta, 'quote_snapshot'), true)
  assert.equal(canSaveCondition(delta, 'market_quote'), false)
  assert.equal(canSaveCondition({ ...price, metric: 'pct_change' }, 'quote_snapshot'), false)
})
