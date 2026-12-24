import test from 'node:test'
import assert from 'node:assert/strict'
import { dashboardEvents, splitChanges, splitConversations, mandateAttention } from '../product/ui/activity/dashboard-model.js'
import type { MandateView } from '../product/ui/mandates/model.js'
import type { ConversationRow } from '../product/ui/activity/conversation-model.js'
import type { ActivityRecord } from '../product/ui/activity/model.js'
const now = 1793325600
const item = (extra: Partial<MandateView> = {}): MandateView => ({
 mandate:{mandate_id:'m',status:'tracking',current_revision:1},generation:0,
 revision:{goal:'复核研究',scope:{entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'financial_summary'},basis:{}},
 baseline:null,executions:[],evidence:[],monitoring:{enabled:true,detail:'按约核对'},...extra,
})
const notice: ActivityRecord = {decision_id:'d',mandate_id:'m',channel:'app',status:'delivered',reason_code:'condition_met',decision_detail:'已保存变化依据',created_at:now-50,updated_at:now-10}
test('同一联系决定按渠道合并，保留独立回执，不把受理当送达',()=>{
 const rows=dashboardEvents([item()],[notice,{...notice,channel:'email',status:'accepted'}])
 assert.equal(rows.length,1); assert.equal(rows[0].records.length,2)
 assert.equal(rows[0].kind,'reminder');assert.equal(rows[0].decisionId,'d')
 assert.match(rows[0].title,/提醒/)
})
test('研究只呈现已保存的终态事实，不把配置、空结果或运行中当成果',()=>{
 const ex=(status:string,id:string,result:any=null)=>({execution_id:id,status,result,updated_at:now-20,created_at:now-100,revision:1,question:'研究',scope:item().revision.scope,current_attempt:null})
 const rows=dashboardEvents([item({executions:[ex('running','r'),ex('queued','q'),ex('succeeded','s',{summary:'保留来源与缺口'}),ex('succeeded','empty'),ex('interrupted','f',{error:'中断原因'})]})],[])
 assert.equal(rows.length,2);assert.ok(rows.some(r=>r.summary==='保留来源与缺口'))
 assert.ok(rows.some(r=>/中断/.test(r.title)))
})
test('近48小时按时间倒序，旧记录和未知时间归历史，未来时间不冒充最新',()=>{
 const base=dashboardEvents([item()],[notice])[0]
 const {recent,history}=splitChanges([{...base,id:'old',at:now-172801},{...base,id:'new',at:now-1},{...base,id:'unknown',at:undefined},{...base,id:'future',at:now+500},{...base,id:'edge',at:now-172800}],now)
 assert.deepEqual(recent.map(r=>r.id),['new','edge']);assert.equal(history.length,3)
})
test('暂停结束不进入待处理，来源异常不伪装成用户确认',()=>{
 const pending=item({mandate:{mandate_id:'p',status:'pending_requirements',current_revision:1}})
 assert.equal(mandateAttention([pending,item({mandate:{mandate_id:'x',status:'paused',current_revision:1}}),item({source_check:{status:'unknown',detail:'provider_timeout'}})]).length,1)
 assert.equal(mandateAttention([pending])[0].id,'mandate:p')
})
test('等待确认与运行放主路径，未运行/完成进历史，未知状态保留可见',()=>{
 const rows=['idle','waiting_user','running','unknown','turn_completed'].map((state,i)=>({id:String(i),rootId:String(i),rootLabel:'对话',label:'对话',kind:'conversation',state})) as ConversationRow[]
 const grouped=splitConversations(rows)
 assert.equal(grouped.attention.length,1);assert.equal(grouped.running.length,1)
 assert.equal(grouped.uncertain.length,1);assert.equal(grouped.history.length,2)
})
test('同一委托换指数后，动态中的旧执行和旧提醒不借用新指数的名称及目标', () => {
  const changed = item({
    mandate: { mandate_id: 'm', current_revision: 2, status: 'tracking' },
    display_name: '创业板指',
    revision: { goal: '创业板指跌至2800点', basis: {},
      scope: { entity_id: 'INDEX:CHINEXT', exchange: 'SZSE', operation: 'market_quote' } },
    activity_executions: [{ execution_id: 'x', mandate_revision: 1, status: 'succeeded', subject_label: '上证指数',
      created_at: now, updated_at: now, result: { summary: '上证指数 3490 点' } }],
  })
  const events = dashboardEvents([changed], [{ ...notice, revision: 1, message_body: '上证指数 3490 点' }])
  assert.equal(events.length, 2)
  assert.equal(events.find((event) => event.kind === 'research')?.name, '上证指数')
  for (const event of events) {
    assert.doesNotMatch(event.name + event.title + event.source, /创业板指|2800/)
    assert.match(event.source, /第 1 版/)
    assert.match(event.summary, /上证指数/)
  }
})
test('没有匹配委托仍保留提醒和回访标识，不补造研究摘要',()=>{
 const row=dashboardEvents([], [notice])[0]
 assert.equal(row.mandateId,'m');assert.equal(row.decisionId,'d')
 assert.match(row.name,/暂未读取/);assert.equal(row.summary,'已保存变化依据')
})

import { groupChanges, visibleChanges } from '../product/ui/activity/group-changes.js'
test('研究按委托和执行版本归组，不合并不同委托、不同版本或提醒', () => {
  const event = dashboardEvents(
    [
      item({
        executions: [
          {
            execution_id: 'a',
            status: 'succeeded',
            revision: 3,
            mandate_revision: 1,
            updated_at: now - 1,
            result: { summary: '结果' },
          } as any,
          {
            execution_id: 'b',
            status: 'failed',
            revision: 3,
            mandate_revision: 1,
            updated_at: now - 2,
            result: { error: '失败' },
          } as any,
          {
            execution_id: 'c',
            status: 'succeeded',
            revision: 5,
            mandate_revision: 2,
            updated_at: now - 3,
            result: { summary: '新版' },
          } as any,
        ],
      }),
      item({
        mandate: { mandate_id: 'm2', status: 'tracking', current_revision: 1 },
        executions: [
          {
            execution_id: 'd',
            status: 'failed',
            revision: 3,
            mandate_revision: 1,
            updated_at: now - 4,
            result: { error: '另一委托' },
          } as any,
        ],
      }),
    ],
    [notice],
  )
  const groups = groupChanges(event)
  assert.equal(groups.length, 4)
  const combined = groups.find((g) => g.latest.executionId === 'a')!
  assert.deepEqual(
    combined.rows.map((r) => r.executionId),
    ['a', 'b'],
  )
  assert.equal(combined.incomplete, 1)
  assert.equal(combined.latest.outcome, 'succeeded')
  assert.equal(groups.find((g) => g.latest.executionId === 'c')!.latest.source, '第 2 版约定')
  assert.equal(groups.find((g) => g.latest.kind === 'reminder')!.rows.length, 1)
})
test('筛选后限制展示，隐藏的提醒不应被当成已查看', () => {
  const base = dashboardEvents([], [notice])[0]
  const groups = groupChanges(
    Array.from({ length: 8 }, (_, i) => ({
      ...base,
      id: String(i),
      decisionId: String(i),
      at: now - i,
      records: [{ ...notice, decision_id: String(i) }],
    })),
  )
  const shown = visibleChanges(groups, 5)
  assert.equal(shown.length, 5)
  assert.deepEqual(
    shown.flatMap((g) => g.rows.flatMap((r) => r.records)).map((r) => r.decision_id),
    ['0', '1', '2', '3', '4'],
  )
})

test('没有可信委托版本的记录不合并，不把执行版本或当前目标冒充旧约定', () => {
  const make = (id: string) =>
    ({
      execution_id: id,
      status: 'failed',
      revision: 9,
      updated_at: now - 1,
      result: { error: '未知原因' },
    }) as any
  const events = dashboardEvents([item({ executions: [make('unknown-a'), make('unknown-b')] })], [])
  assert.equal(groupChanges(events).length, 2)
  assert.ok(events.every((e) => e.source === '约定待核对'))
})

test('历史判断未知必须在合并摘要中保留待核实提示', () => {
  const base = dashboardEvents([], [notice])[0]
  const research = {
    ...base,
    kind: 'research' as const,
    mandateId: 'm',
    revision: 1,
    outcome: 'succeeded' as const,
    records: [],
  }
  const group = groupChanges([
    { ...research, id: 'new', warning: undefined },
    { ...research, id: 'old', warning: '部分判断待核实' },
  ])[0]
  assert.equal(group.uncertain, 1)
})

test('轻量动态保留成功、失败、历史版本、证据数及未知，不把运行进度覆盖为旧记录', () => {
  const current=item({activity_executions:[{
    execution_id:'saved',status:'succeeded',created_at:now-30,updated_at:now-20,
    mandate_revision:1,result:{summary:'已保存的摘要'},evidence_count:1431,
    has_uncertain_judgements:true,
  },{
    execution_id:'failed',status:'failed',created_at:now-50,updated_at:now-40,
    mandate_revision:1,result:{error:'资料不足'},
  }],executions:[{status:'running',execution_id:'current'} as any]})
  const events=dashboardEvents([current],[])
  assert.deepEqual(events.map(e=>e.executionId),['saved','failed'])
  assert.equal(events[0].evidenceCount,1431)
  assert.equal(events[0].warning,'部分判断待核实')
  assert.equal(events[1].outcome,'failed')
  assert.equal(current.executions[0].status,'running')
})
