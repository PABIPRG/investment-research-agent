import test from 'node:test'
import assert from 'node:assert/strict'
import {createTTradeTools} from '../product/chat/t-trade-tools.js'

const exec={agent:{session:{id:'chat'}},callId:'t-trade-call',signal:new AbortController().signal} as any
const answer={answers:[{id:'business-confirm',selected:['确认执行']}]}
const mandate='MND_'+'a'.repeat(32)
const watch='TTW_'+'b'.repeat(32)

test('创建工具先确认，再提交低吸价、默认涨幅、会话与幂等键',async()=>{
 const original=globalThis.fetch;let asked=0,body:any
 try{
  globalThis.fetch=async(_url,init)=>{body=JSON.parse(String(init?.body));return Response.json({mandate:{mandate_id:mandate}})}
  const tool=createTTradeTools('http://127.0.0.1:18000','fixture',async()=>{asked++;return answer}).find(t=>t.name==='create_t_trade_reminder')!
  const result=await tool.execute({confirmation_id:'confirmed',ticker:'600519',buy_below:100},exec) as any
  assert.equal(result.ok,true);assert.equal(asked,1)
  assert.equal(body.ticker,'600519');assert.equal(body.buy_below,100)
  assert.equal(body.surge_percent,3);assert.equal(body.session_id,'chat')
  assert.match(body.request_key,/^chat:[a-f0-9]{64}$/)
 }finally{globalThis.fetch=original}
})

test('取消只发观察、停止结束来源；非低吸委托拒绝操作',async()=>{
 const original=globalThis.fetch;let asked=0,calls:string[]=[]
 try{
  globalThis.fetch=async(url,init)=>{
   assert.equal(new Headers(init?.headers).get('X-Huohuo-Chat-Session'),'chat')
   calls.push(String(url)+' '+(init?.method||'GET'))
   if(String(url).includes('/mandates/'))return Response.json({t_trade:{kind:'low_buy',ticker:'600519',watches:[{watch_id:watch,status:'armed',window_end:'2026-11-05T15:00:00+08:00'}]}})
   return Response.json({status:'cancelled'})
  }
  const tools=createTTradeTools('http://127.0.0.1:18000','fixture',async()=>{asked++;return answer})
  const cancel=tools.find(t=>t.name==='manage_t_trade_reminder')!
  const result=await cancel.execute({action:'cancel',mandate_id:mandate,watch_id:watch},exec) as any
  assert.equal(result.ok,true);assert.equal(asked,1)
  assert.ok(calls.some(x=>x.includes('/t-trade/cancel POST')))
  assert.ok(!calls.some(x=>x.includes('/t-trade/disable')))

  calls=[];asked=0
  const disable=tools.find(t=>t.name==='manage_t_trade_reminder')!
  await disable.execute({action:'disable',mandate_id:mandate},{...exec,callId:'disable-call'})
  assert.ok(calls.some(x=>x.includes('/t-trade/disable POST')))

  globalThis.fetch=async()=>Response.json({t_trade:{kind:'t_watch'}})
  const wrong=await disable.execute({action:'disable',mandate_id:mandate},{...exec,callId:'wrong-kind'}) as any
  assert.equal(wrong.ok,false);assert.match(wrong.detail,/不是低吸做T提醒/)
 }finally{globalThis.fetch=original}
})
