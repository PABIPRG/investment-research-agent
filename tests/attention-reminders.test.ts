import test from 'node:test'
import assert from 'node:assert/strict'
import {ingest,acknowledge,type ReminderState, interactionMatches} from '../product/ui/reminders/model.js'
import {parseProductLink} from '../product/ui/navigation.js'
import {observeInteraction} from '../product/ui/reminders/interaction.js'
const initial:ReminderState={scope:'',seen:[],pending:[]}
const row={id:'attention:first:0',kind:'attention' as const,persistent:true,attention_id:'ATN_'+'a'.repeat(32),title:'请补充研究范围',body:'选择报告期',created_at:1}
test('临时隐藏、只读回看和转交审批保留提醒，答复和审批完成按原编号收起', async () => {
  const ended: string[] = []
  const record = (session: string, call?: string) => { ended.push(session + '/' + call) }
  let closed = false
  const listeners = new Set<() => void>()
  const question = {
    kind: 'plan-review', sessionId: 's', callId: 'plan',
    getSnapshot: () => ({closed}),
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
  }
  const hide = observeInteraction(question, record)
  for (const listener of listeners) listener()
  hide?.()
  assert.equal(listeners.size,0)
  observeInteraction({...question, review: []}, record)
  assert.equal(listeners.size,0)
  const approval = {kind: 'approval', sessionId: 's', callId: 'approve'}
  observeInteraction({...approval, result:Promise.reject(new Error('delegated'))}, record)
  await Promise.resolve()
  assert.deepEqual(ended,[])
  const stop = observeInteraction(question, record)
  closed = true
  for (const listener of listeners) listener()
  stop?.()
  observeInteraction({...approval, result:Promise.resolve('deny')}, record)
  await Promise.resolve()
  assert.deepEqual(ended,['s/plan','s/approve'])
})
test('问答收起只匹配同一对话的原交互，旧记录和同名问题不可推断为已回答', () => {
  const active = {...row, session_id: 'chat', interaction_id: 'first'}
  assert.ok(interactionMatches(active, 'chat', 'first'))
  assert.ok(!interactionMatches(active, 'other', 'first'))
  assert.ok(!interactionMatches(active, 'chat', 'next'))
  assert.ok(!interactionMatches({...row, session_id: 'chat'}, 'chat', 'first'))
  assert.ok(!interactionMatches({...active, kind: 'test'}, 'chat', 'first'))
})
test('新浏览器首次打开恢复待处理事项，收起只影响本次展示；解决后同步移除',()=>{
  const feed={scope:'fixture',items:[row]}
  const first=ingest(initial,feed,true)
  assert.equal(first.pending.length,1)
  assert.equal(ingest(acknowledge(first,row.id),feed).pending.length,0)
  assert.equal(ingest(initial,feed,true).pending.length,1)
  assert.equal(ingest(first,{scope:'fixture',items:[]}).pending.length,0)
  assert.equal(ingest(initial,{scope:'fixture',items:[{...row,persistent:false,kind:'mandate'}]},true).pending.length,0)
})
test('同一事项更新后保留最新来源，稍后提醒的新一轮不会被已展示记录吞掉',()=>{
  const state=ingest(initial,{scope:'fixture',items:[row]},true)
  const updated=ingest(state,{scope:'fixture',items:[{...row,body:'更新后的原因'}]})
  assert.equal(updated.pending[0].body,'更新后的原因')
  assert.equal(ingest(acknowledge(state,row.id),{scope:'fixture',items:[{...row,id:'attention:first:1'}]}).pending.length,1)
})
test('精确提醒链接保留决定坐标，拒绝缺少委托、重复参数和任意页面组合',()=>{
 const mandate='MND_'+'a'.repeat(32),decision='DEC_'+'b'.repeat(32)
 assert.equal(parseProductLink(`#huohuo-view=mandates&mandate=${mandate}&decision=${decision}`)?.decision,decision)
 assert.equal(parseProductLink(`#huohuo-view=chat&decision=${decision}`),null)
 assert.equal(parseProductLink(`#huohuo-view=mandates&mandate=${mandate}&decision=${decision}&decision=${decision}`),null)
 assert.equal(parseProductLink('#huohuo-view=chat&session=fixture-session&attention='+row.attention_id)?.session,'fixture-session')
})
