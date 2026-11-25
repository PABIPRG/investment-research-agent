import test from 'node:test'
import assert from 'node:assert/strict'
import {createNotificationTools} from '../product/chat/notification-tools.js'
const exec={agent:{session:{id:'trusted-chat'}},callId:'attention-call',signal:new AbortController().signal} as any
const id='ATN_'+'a'.repeat(32)
test('聊天查看与页面共用待处理服务，模型不能注入主体或接收目标',async()=>{
 const old=globalThis.fetch;const writes:any[]=[]
 try{
  globalThis.fetch=async(url,init)=>{
   if(String(url).endsWith('/respond')){writes.push(JSON.parse(String(init?.body)));return Response.json({id,status:'pending'})}
   return Response.json({items:[{id,title:'资料研究没能完成'}]})
  }
  let asks=0
  const tool=createNotificationTools('http://127.0.0.1:18000','fixture',async()=>{asks++;return {answers:[]}}).find(t=>t.name==='respond_pending_reminder')!
  await tool.execute({id,action:'view'},exec)
  assert.equal(asks,0);assert.equal(writes.length,1);assert.equal(writes[0].action,'view')
  assert.ok(writes[0].request_key);assert.equal(writes[0].principal,undefined)
  await assert.rejects(tool.execute({id,action:'view',principal:'other'},exec),/未允许字段/)
 }finally{globalThis.fetch=old}
})
test('稍后或忽略须原生确认；取消不提交，原生待确认不能被忽略代替',async()=>{
 const old=globalThis.fetch;let writes=0,asks=0,session=false
 try{
  globalThis.fetch=async(url)=>{
   if(String(url).endsWith('/respond')){writes++;return Response.json({id,status:'pending'})}
   return Response.json({items:[{id,title:'需要你处理',...(session?{session_id:'fixture-session'}:{})}]})
  }
  const cancelled=createNotificationTools('http://127.0.0.1:18000','fixture',async()=>{asks++;return {answers:[]}}).find(t=>t.name==='respond_pending_reminder')!
  await cancelled.execute({id,action:'snooze'},exec);assert.equal(asks,1);assert.equal(writes,0)
  const confirmed=createNotificationTools('http://127.0.0.1:18000','fixture',async()=>({answers:[{id:'business-confirm',selected:['确认执行']}]})).find(t=>t.name==='respond_pending_reminder')!
  await confirmed.execute({id,action:'snooze'},exec);assert.equal(writes,1)
  session=true
  const blocked=await confirmed.execute({id,action:'ignore'},{...exec,callId:'ignore-call'}) as any
  assert.equal(blocked.ok,false);assert.match(blocked.detail,/回到原对话/)
  assert.equal(writes,1)
 }finally{globalThis.fetch=old}
})
