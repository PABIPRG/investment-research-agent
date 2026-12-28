import assert from 'node:assert/strict'
import test from 'node:test'
import { mandateTerms } from '../product/ui/mandates/terms.js'
import {
  mandatePriority,
  mandateSituation,
  matchesStatus,
} from '../product/ui/mandates/situation.js'
import type { MandateView } from '../product/ui/mandates/model.js'

function quote(): MandateView {
  return {
    mandate: { mandate_id: 'MND_test', current_revision: 2, status: 'tracking' },
    generation: 3,
    revision: {
      goal: '旧文字里有 25 元，不能用它回填目前的条件',
      scope: { entity_id: 'SEC:CN:A:688825', exchange: 'SSE', operation: 'market_quote' },
      basis: {},
      contact_policy: { mode: 'condition', channels: ['app'] },
    },
    execution_mode: 'program_price',
    effective_rule: {
      mode: 'condition',
      condition: { type: 'numeric', metric: 'price', operator: '<=', threshold: 28.8498 },
      notify_on: 'first_entry',
      cooldown_minutes: 0,
    },
    contact_rule_description: '条件满足时联系 · 价格 <= 28.8498 CNY/share',
    monitoring: {
      enabled: true,
      state: 'calendar_unavailable',
      interval_seconds: 60,
      detail: '交易日历暂不可用',
    },
    baseline: null,
    executions: [],
    evidence: [],
  }
}

test('列表和概览使用同一条正式规则，含等号和四位价格，不混入旧目标和内部单位', () => {
  const item = quote()
  const terms = mandateTerms(item)
  assert.equal(terms.condition, '股价不高于 28.8498 元')
  assert.equal(terms.preview, terms.condition)
  assert.equal(terms.cadence, '交易时段每分钟一次')
  assert.equal(terms.delivery, '应用内提醒一次')
  assert.equal(terms.history, '检查记录')
  assert.equal(
    mandateTerms({
      ...item,
      position_risk: { kind: 'stop_loss', basis_cost: 31, resolved_price: 28.8498 },
    }).topic,
    '止损提醒',
  )
  assert.equal(
    mandateTerms({ ...item, monitoring: { ...item.monitoring, interval_seconds: 900 } }).cadence,
    '交易时段每 15 分钟一次',
  )
  assert.equal(
    mandateTerms({ ...item, monitoring: { ...item.monitoring, interval_seconds: undefined } })
      .cadence,
    undefined,
  )
})

test('指数、组合条件和未知规则不被简化成普通股价或错误的提醒次数', () => {
  const item = quote()
  item.revision.scope.entity_id = 'INDEX:SSE:000001'
  item.effective_rule = {
    mode: 'condition',
    notify_on: 'transition',
    cooldown_minutes: 60,
    condition: { type: 'numeric', metric: 'price', operator: '>=', threshold: 3500 },
  }
  const points = mandateTerms(item)
  assert.equal(points.condition, '指数点位不低于 3500 点')
  assert.match(points.repeat!, /60 分钟/)
  assert.doesNotMatch(points.delivery, /一次/)
  assert.match(mandateSituation(item).title, /点位/)
  item.revision.scope.entity_id = 'SEC:CN:A:688825'
  item.effective_rule.condition = {
    type: 'any',
    conditions: [
      item.effective_rule.condition!,
      {
        type: 'all',
        conditions: [
          { type: 'numeric', metric: 'price', operator: '<', threshold: 28.12 },
          { type: 'numeric', metric: 'pct_change', operator: '<=', threshold: -3.5 },
        ],
      },
    ],
  }
  assert.equal(
    mandateTerms(item).condition,
    '股价不低于 3500 元 或 （股价低于 28.12 元 且 涨跌幅不高于 -3.5%）',
  )
  item.effective_rule.condition = {
    type: 'numeric',
    metric: 'future_field',
    operator: '>',
    threshold: 12,
  }
  item.contact_rule_description = '已保存的高级条件'
  assert.equal(mandateTerms(item).condition, '已保存的高级条件')
})

test('日历未知、过期报价、休市都不算需我处理，也不替代到价判断', () => {
  const item = quote()
  const calendar = mandateSituation(item)
  assert.match(calendar.title, /无法判断是否到价/)
  assert.match(calendar.detail!, /确认开市后/)
  assert.doesNotMatch(calendar.detail!, /你不用操作|未到价/)
  for (const state of ['calendar_unavailable', 'awaiting_quote', 'waiting_open'] as const) {
    item.monitoring.state = state
    assert.equal(matchesStatus(item, 'needs_action'), false)
    assert.doesNotMatch(mandateSituation(item).title, /未到价|需我|已暂停/)
  }
  assert.equal(mandateSituation(item).title, '等待开盘')
})

test('用户要选来源、换来源或补范围才进入需我处理，暂停和结束优先', () => {
  const item = quote()
  for (const status of ['waiting_for_binding', 'blocked'] as const) {
    item.monitoring = { enabled: false, status, detail: '取数已暂停' }
    item.source_agreement = { key: 'mandate/MND_test', version: 1, status }
    assert.equal(matchesStatus(item, 'needs_action'), true)
    assert.equal(matchesStatus(item, 'tracking'), true)
    assert.equal(
      mandateSituation(item).sourceAction,
      status === 'waiting_for_binding' ? '选择资料源' : '更换资料源',
    )
    for (const state of ['paused', 'ended']) {
      const stopped = { ...item, mandate: { ...item.mandate, status: state } }
      assert.equal(matchesStatus(stopped, 'needs_action'), false)
      assert.equal(mandateSituation(stopped).sourceAction, undefined)
      assert.doesNotMatch(mandateSituation(stopped).title, /跟进中|选择资料源/)
    }
  }
  item.mandate.status = 'pending_requirements'
  assert.equal(matchesStatus(item, 'needs_action'), true)
  assert.equal(mandateSituation(item).sourceAction, undefined)
})

test('失败处理遵守实际责任、当前版本和取消代次，不将系统恢复算作用户待办', () => {
  const item = quote()
  item.monitoring = { enabled: true, detail: '持续检查' }
  const failure: NonNullable<MandateView['failure_handling']> = {
    mandate_id: 'MND_test',
    mandate_revision: 2,
    generation: 3,
    execution_id: 'x',
    reason: '模型配置待核对',
    reason_code: 'model_configuration',
    recovery_action: 'retry_baseline',
    responsibility: 'user',
    impact: '',
    next_step: '',
    recovering: false,
  }
  item.failure_handling = failure
  assert.equal(matchesStatus(item, 'needs_action'), true)
  for (const change of [
    { mandate_revision: 1 },
    { generation: 2 },
    { recovering: true },
    { mandate_id: 'different' },
    { responsibility: 'system' as const },
  ]) {
    assert.equal(
      matchesStatus({ ...item, failure_handling: { ...failure, ...change } }, 'needs_action'),
      false,
    )
  }
  item.failure_handling = null
  item.t_trade = {
    kind: 'low_buy',
    watches: [
      {
        watch_id: 'w',
        mandate_id: 'watch',
        status: 'waiting_for_binding',
        surge_percent: 3,
        detail: '',
        window_end: '',
      },
    ],
  }
  assert.equal(matchesStatus(item, 'needs_action'), true)
})

test('定时交付和只读日程保留研究问题与原时间口径，不虚构下一次或查价频率', () => {
  const item = quote()
  item.execution_mode = 'research'
  item.revision.goal = '分析回款变化'
  item.revision.scope.operation = 'financial_summary'
  item.revision.contact_policy = { mode: 'scheduled_delivery', channels: ['app', 'email'] }
  item.effective_rule = { mode: 'scheduled_delivery', time: '16:00', trading_days_only: true }
  item.monitoring = { enabled: false, detail: '按日程执行' }
  item.contact_rule_description = '按时交付研究结果 · 每个交易日 16:00（北京时间）'
  let terms = mandateTerms(item)
  assert.equal(terms.history, '研究记录')
  assert.match(terms.preview, /分析回款变化/)
  assert.match(terms.schedule!, /每个交易日 16:00/)
  assert.match(terms.delivery, /邮件/)
  assert.equal(terms.cadence, undefined)
  assert.match(mandateSituation(item).title, /日程.*核对/)
  item.contact_rule_description = '按时交付研究结果 · 日程 0 16 * * 1（Asia/Shanghai）'
  terms = mandateTerms(item)
  assert.doesNotMatch(terms.schedule!, /每日|每个交易日/)
  assert.match(terms.schedule!, /0 16/)
})

test('全部视图先列需要操作和检查异常的委托，最后放已暂停和已结束', () => {
  const waiting = quote()
  const rank = (item: MandateView) => mandatePriority(item, mandateSituation(item))
  const active = quote()
  active.monitoring.state = 'waiting_open'
  const halted = (status: string) => ({ ...active, mandate: { ...active.mandate, status } })
  const items = [halted('pending_requirements'), waiting, active, halted('paused'), halted('ended')]
  assert.deepEqual(
    [...items].reverse().sort((a, b) => rank(a) - rank(b)),
    items,
  )
  const risk = {
    ...active,
    position_risk: {
      kind: 'stop_loss',
      basis_cost: 30,
      resolved_price: 26,
      reason: 'position_target_consumed',
    },
  }
  assert.equal(matchesStatus(risk, 'needs_action'), false)
  risk.position_risk.reason = 'position_cost_unknown'
  assert.equal(matchesStatus(risk, 'needs_action'), true)
  assert.match(mandateSituation(risk).title, /需要核对/)
})

test('确认为定时检查时保留时间和触发条件，用户首次满足不提醒的约定不能丢失', () => {
  const item = quote()
  item.revision.contact_policy = {
    mode: 'periodic_check',
    channels: ['app'],
    schedule: { cron: '30 9 * * *', timezone: 'Asia/Shanghai' },
  }
  item.effective_rule = {
    ...item.effective_rule,
    mode: 'periodic_check',
    time: '09:30',
    trading_days_only: true,
    notify_on: 'reentry',
  }
  item.monitoring = { enabled: false, detail: '按日程执行' }
  const terms = mandateTerms(item)
  assert.equal(terms.condition, '股价不高于 28.8498 元')
  assert.equal(terms.schedule, '每个交易日 09:30（北京时间）')
  assert.match(terms.repeat!, /首次满足不提醒/)
  assert.doesNotMatch(terms.delivery, /一次/)
})
