import test from 'node:test'
import assert from 'node:assert/strict'
import {createMandateBridge} from '../product/ui/mandate-bridge.js'
test('委托桥拒绝任意路径、主体字段不透传成身份、非法方法和ID',async()=>{
 const bridge=createMandateBridge('http://127.0.0.1:18586','test-token')
 for(const req of [new Request('http://localhost/api/huohuo/mandate?id=../worker/claim'),new Request('http://localhost/api/huohuo/mandates?url=evil'),new Request('http://localhost/api/huohuo/mandate-command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'pause',mandate_id:'../worker'})})]) assert.ok((await bridge(req)).status>=400)
 assert.throws(()=>createMandateBridge('http://evil.invalid','token'))
})

test('动态轻量分页沿用委托归属与固定路径，超限保留机器可识别原因', async () => {
 const original=globalThis.fetch
 const bridge=createMandateBridge('http://127.0.0.1:18586','test-token')
 const id='MND_'+'a'.repeat(32)
 try {
  globalThis.fetch=async(input,options)=>{
   assert.equal(String(input),`http://127.0.0.1:18586/mandates/${id}/history/activity/after/EXE_saved`)
   assert.equal((options?.headers as Record<string,string>).Authorization,'Bearer test-token')
   return Response.json({executions:[],next_cursor:null})
  }
  const response=await bridge(new Request(`http://localhost/api/huohuo/mandate-history?id=${id}&section=activity&after=EXE_saved`))
  assert.equal(response.status,200)
  assert.deepEqual(await response.json(),{executions:[],next_cursor:null})
  globalThis.fetch=async()=>new Response('x'.repeat(8_000_001))
  const oversized=await bridge(new Request('http://localhost/api/huohuo/mandate-summaries'))
  assert.equal(oversized.status,502)
  assert.equal((await oversized.json()).error,'response_too_large')
 }finally{globalThis.fetch=original}
})
