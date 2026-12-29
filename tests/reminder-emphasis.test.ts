import { test } from 'node:test'
import assert from 'node:assert/strict'
import { type Reminder, ingest, acknowledge } from '../product/ui/reminders/model.js'
import { emphasisFor, reminderHead, newFocus } from '../product/ui/reminders/emphasis.js'

const now = 1800000000
const make = (id: string, level: 'risk' | 'opportunity' | 'clue', focus = false): Reminder => ({
  id: 'decision:' + id,
  kind: 'mandate',
  persistent: true,
  decision_id: id,
  mandate_id: 'm' + id,
  title: '只核对业务信号',
  body: '',
  created_at: now - 1,
  emphasis: {
    level,
    reason:
      level === 'risk' ? 'stop_loss' : level === 'opportunity' ? 'low_buy' : 'price_condition',
    value: 9,
    line: 10,
    source_at: now - 3,
    expires_at: now + 90,
    focus,
  },
})
const risk = make('1', 'risk'),
  opportunity = make('2', 'opportunity'),
  clue = make('3', 'clue'),
  urgent = make('4', 'risk', true)
const initial = { scope: 'one', seen: [], pending: [] }
const feed = { scope: 'one', items: [clue, opportunity, risk, urgent] }

test('业务分级选择展示项，保留收起、同级顺序和余下的普通提醒', () => {
  const q = ingest(initial, feed)
  assert.equal(reminderHead(q.pending, now), urgent)
  assert.deepEqual(q.pending, feed.items)
  const rest = acknowledge(q, urgent.id)
  assert.equal(reminderHead(rest.pending, now), risk)
  assert.equal(reminderHead([clue, opportunity], now), opportunity)
  assert.equal(reminderHead([risk, make('5', 'risk')], now), risk)
  assert.equal(reminderHead(q.pending, now + 90), clue)
})

test('未知、过期、模拟和测试都不能从文字或不完整标记升级', () => {
  assert.equal(emphasisFor(urgent, now)?.focus, true)
  assert.equal(emphasisFor({ ...urgent, persistent: false }, now), undefined)
  assert.equal(emphasisFor(urgent, NaN), undefined)
  assert.equal(
    emphasisFor({ ...opportunity, emphasis: { ...opportunity.emphasis!, value: 12 } }, now),
    undefined,
  )
  assert.equal(
    emphasisFor({ ...opportunity, emphasis: { ...opportunity.emphasis!, reason: 't_watch' } }, now),
    undefined,
  )
  for (const kind of ['attention', 'strategy', 'evolution', 'test'] as const)
    assert.equal(emphasisFor({ ...urgent, kind }, now), undefined)
  for (const patch of [
    { source_at: NaN },
    { expires_at: now },
    { source_at: now + 1 },
    { line: 0 },
    { value: 10 },
    { reason: 'low_buy' as const },
    { focus: undefined },
  ])
    assert.equal(
      emphasisFor(
        {
          ...urgent,
          emphasis: { ...urgent.emphasis!, ...patch } as NonNullable<Reminder['emphasis']>,
        },
        now,
      ),
      undefined,
    )
  assert.equal(
    emphasisFor({ ...urgent, emphasis: undefined, title: '紧急风险！立即止损' }, now),
    undefined,
  )
})

test('首屏、恢复前台、已见和非当前事件只保留卡片，不补播聚焦', () => {
  const before = ingest(initial, { ...feed, items: [clue] })
  assert.equal(newFocus(before, feed, false, now), urgent.id)
  assert.equal(newFocus(before, feed, true, now), undefined)
  assert.equal(newFocus({ ...initial, scope: 'different' }, feed, false, now), undefined)
  assert.equal(newFocus(ingest(before, feed), feed, false, now), undefined)
  assert.equal(newFocus(before, { ...feed, items: [risk, opportunity] }, false, now), undefined)
  assert.equal(newFocus(before, feed, false, now + 120), undefined)
})
