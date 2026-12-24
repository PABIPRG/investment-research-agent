import test from 'node:test'
import assert from 'node:assert/strict'
import {
  detailProgress,
  detailScope,
  recordWindow,
  recoveryCommand,
  sameRecovery,
} from '../product/ui/mandates/detail-model.js'
import type { MandateView } from '../product/ui/mandates/model.js'
import { followupProgress } from '../product/ui/activity/followup.js'
import { arrivalStatus } from '../product/ui/shell/arrival-model.js'
import { uiDictionaries } from '../product/ui/i18n/runtime.js'
const base = {
  mandate: { mandate_id: 'MND_fixture', status: 'tracking', current_revision: 2 },
  revision: {
    goal: '目标',
    scope: {
      entity_id: 'cn_stock:600879',
      exchange: 'SSE',
      operation: 'market_brief',
      period: 'post',
    },
    basis: {},
    contact_policy: { mode: 'scheduled_delivery' },
  },
  baseline: null,
  executions: [],
  evidence: [],
  generation: 0,
  monitoring: { enabled: true, detail: '按约执行' },
} as MandateView
const execution = (revision?: number, status = 'failed') => ({
  execution_id: 'fixture',
  mandate_revision: revision,
  revision: 99,
  status,
  question: '',
  scope: base.revision.scope,
  created_at: 1,
  updated_at: 2,
  current_attempt: null,
  result: { error: '原始长错误：不确定任务是否创建。' },
})
function intradayView(state: string): MandateView {
  return {
    ...base,
    revision: {
      ...base.revision,
      scope: { ...base.revision.scope, operation: 'market_quote' },
      contact_policy: { mode: 'condition' },
    },
    monitoring: { enabled: true, state, detail: '开市后每分钟检查行情' },
    executions: [execution(2, 'queued')],
  } as MandateView
}

test('等待开盘和行情异常优先于排队，委托详情、首页和动态保留同一真实状态', () => {
  for (const [state, title, kind] of [
    ['waiting_open', '等待开盘', 'waiting'],
    ['calendar_unavailable', '暂无法确认交易时段', 'attention'],
    ['awaiting_quote', '行情待更新', 'attention'],
  ]) {
    const item = intradayView(state)
    assert.equal(detailProgress(item).title, title)
    assert.equal(detailProgress(item).latest?.execution_id, 'fixture')
    assert.equal(arrivalStatus(item).title, title)
    const [activity] = followupProgress([item])
    assert.equal(activity.kind, kind)
    assert.ok(activity.detail.includes(title))
  }
  const item = intradayView('waiting_open')
  assert.equal(
    arrivalStatus(item, (key) => uiDictionaries.en[key]).title,
    'Waiting for market open',
  )
  item.executions = [execution(2, 'failed')]
  assert.equal(detailProgress(item).title, '等待开盘')
  assert.equal(detailProgress(item).latest?.result?.error, execution().result.error)
})

test('恢复、暂停和实际在途状态不会沿用等待提示，正在采集也不报错', () => {
  const item = intradayView('waiting_open')
  item.executions = [execution(2, 'running')]
  assert.equal(detailProgress(item).title, '正在处理这次委托')
  assert.equal(followupProgress([item])[0].kind, 'running')
  item.mandate = { ...item.mandate, status: 'paused' }
  item.executions = []
  assert.notEqual(detailProgress(item).title, '等待开盘')
  const open = intradayView('open')
  open.source_check = { status: 'collecting', detail: '正在采集' }
  assert.equal(detailProgress(open).title, '正在等待处理')
  assert.equal(followupProgress([open])[0].kind, 'queued')
  open.executions = []
  assert.equal(followupProgress([open])[0].kind, 'waiting')
  assert.notEqual(arrivalStatus(open).title, uiDictionaries.zh['arrival.sourceFailed'])
})

test('旧约定的失败不能充当当前约定的进展，也不能开放重试入口', () => {
  const progress = detailProgress({ ...base, executions: [execution(1)] })
  assert.equal(progress.latest, undefined)
  assert.equal(progress.previous?.mandate_revision, 1)
  assert.equal(progress.retryBaseline, false)
  assert.equal(progress.title, '当前约定还没有执行记录')
})
test('没有约定版本的记录保持历史未知，不使用执行自身版本冒充约定版本', () => {
  assert.equal(detailProgress({ ...base, executions: [execution()] }).latest, undefined)
})
test('当前失败只给确定性状态，原始错误另行保留，定时交付不显示重建比较基准', () => {
  const progress = detailProgress({
    ...base,
    requires_comparison_baseline: false,
    executions: [execution(2)],
  })
  assert.equal(progress.title, '最近一次未完成')
  assert.ok(!progress.detail.includes('不确定任务'))
  assert.equal(progress.latest?.result?.error, '原始长错误：不确定任务是否创建。')
  assert.equal(progress.retryBaseline, false)
})
test('研究范围来自正式结构，未知盘前盘后不猜测', () => {
  assert.equal(detailScope(base), '盘后资料')
  assert.equal(
    detailScope({
      ...base,
      revision: { ...base.revision, scope: { ...base.revision.scope, period: undefined } },
    }),
    '盘前 / 盘后资料',
  )
})

test('历史列表默认只显示五条，深链指定的更早记录单独保留而不铺开前面全部记录', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))
  const window = recordWindow(rows, 5, (row) => row.id, '80')
  assert.equal(window.length, 6)
  assert.equal(window[0].id, '80')
  assert.equal(
    recordWindow(rows, 85, (row) => row.id, '80').filter((row) => row.id === '80').length,
    1,
  )
})

test('价格结果必须关联同一执行的正式联系决定，不能借用旧决定标成到价', () => {
  const row = execution(2, 'succeeded')
  const item = {
    ...base,
    execution_mode: 'program_price' as const,
    executions: [row],
    decisions: [
      {
        decision_id: 'old',
        job_id: 'old-job',
        condition_result: 'met',
        decision: 'send',
        detail: '',
        reason_code: 'condition_met',
      },
    ],
  }
  assert.equal(detailProgress(item).title, '最近一次已完成')
  assert.equal(
    detailProgress({
      ...item,
      results: [
        { job_id: 'old-job', stale: false, structured_result: { execution_id: row.execution_id } },
      ],
    }).title,
    '上次核对已达到提醒价',
  )
})

test('基准重建和失败补做绑定确认时的委托、版本、代次与失败执行', () => {
  for (const action of ['retry_baseline', 'retry_failed'] as const) {
    const handling = {
      mandate_id: base.mandate.mandate_id,
      mandate_revision: 2,
      generation: 0,
      execution_id: 'failed-A',
      recovery_action: action,
      recovering: false,
      reason_code: 'unknown',
      reason: '待核对',
      responsibility: 'unknown' as const,
      impact: '',
      next_step: '',
    }
    const item = { ...base, failure_handling: handling }
    const confirmed = recoveryCommand(item)
    assert.deepEqual(confirmed, {
      action,
      mandate_id: handling.mandate_id,
      expected_revision: 2,
      expected_generation: 0,
      execution_id: 'failed-A',
    })
    assert.ok(confirmed)
    assert.ok(sameRecovery(item, confirmed))
    const changed = [
      { ...item, failure_handling: { ...handling, execution_id: 'failed-B' } },
      { ...item, mandate: { ...item.mandate, current_revision: 3 } },
      { ...item, generation: 1, failure_handling: { ...handling, generation: 1 } },
      { ...item, mandate: { ...item.mandate, mandate_id: 'MND_other' } },
      { ...item, failure_handling: { ...handling, recovery_action: null } },
      {
        ...item,
        failure_handling: {
          ...handling,
          recovery_action:
            action === 'retry_failed' ? ('retry_baseline' as const) : ('retry_failed' as const),
        },
      },
      { ...item, failure_handling: { ...handling, recovering: true } },
      { ...item, failure_handling: null },
    ]
    for (const updated of changed) assert.equal(sameRecovery(updated, confirmed), false)
    assert.equal(confirmed.execution_id, 'failed-A')
  }
})
