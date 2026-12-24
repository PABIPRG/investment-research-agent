import test from 'node:test'
import assert from 'node:assert/strict'
import {createInvestmentBridge} from '../product/ui/investment-bridge.js'
import {createInvestmentTools} from '../product/chat/investment-tools.js'
test('对话中尝试绑定指数提醒时不读取持仓、不弹出确认且不修改委托', async (t) => {
  const mandate_id = 'MND_' + 'd'.repeat(32)
  const requests: string[] = []
  let prompts = 0
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url.pathname)
    return Response.json({ revision: { scope: { entity_id: 'INDEX:CSI300' } } })
  })
  const tool = createInvestmentTools('http://127.0.0.1:18620', 'test-token', async () => {
    prompts++
  }).find((row) => row.name === 'bind_mandate_investment_collection')!
  const result = await tool.execute({
    mandate_id, collection: 'holdings', mode: 'dynamic',
    expected_revision: 1, expected_generation: 0, expected_fact_version: 1,
  }, { agent: { session: { id: 'local' } }, callId: 'bind', signal: new AbortController().signal } as any) as any
  assert.equal(result.ok, false)
  assert.match(result.detail, /指数/)
  assert.deepEqual(requests, ['/mandates/' + mandate_id])
  assert.equal(prompts, 0)
})
test('投资桥只允许固定路由与操作',async()=>{
 const bridge=createInvestmentBridge('http://127.0.0.1:18620','test-token')
 for(const req of [new Request('http://localhost/api/huohuo/investment?principal=other'),new Request('http://localhost/api/huohuo/investment-command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'../worker/claim'})}),new Request('http://localhost/api/huohuo/investment',{method:'DELETE'})])assert.ok((await bridge(req)).status>=400)
 assert.throws(()=>createInvestmentBridge('https://example.invalid','x'))
})
test('投资事实读取工具读取统一事实，失败不等于空集合',async()=>{
 const original=globalThis.fetch
 try{
  globalThis.fetch=async()=>{throw new Error('offline')}
  const tool=createInvestmentTools('http://127.0.0.1:18620','test-token')[0]
  const result=await tool.execute({}, {agent:{session:{id:'test'}},callId:'read-test',signal:new AbortController().signal} as any)
  assert.deepEqual(result,{ok:false,error:'investment_read_failed'})
 }finally{globalThis.fetch=original}
})
test('账户查询固定GET注入主体凭据，不允许参数覆盖或写操作',async()=>{
 const original=globalThis.fetch
 try{
  let calls=0
  globalThis.fetch=async(url,init)=>{
   calls++;assert.equal(String(url),'http://127.0.0.1:18620/investment/account'+(calls===2?'/chat':''))
   assert.equal(init?.method,calls===2?'POST':'GET');assert.equal((init?.headers as any).Authorization,'Bearer test-token')
   if(calls===2)assert.deepEqual(JSON.parse(String(init?.body)),{session_id:'test'})
   return Response.json({fact_version:0,holdings_count:0,market_value:{value:0,status:'ok'}})
  }
  const bridge=createInvestmentBridge('http://127.0.0.1:18620','test-token')
  const good=await bridge(new Request('http://localhost/api/huohuo/investment-account'))
  assert.equal(good.status,200);assert.equal((await good.json()).market_value.value,0)
  for(const req of [new Request('http://localhost/api/huohuo/investment-account?principal=other'),new Request('http://localhost/api/huohuo/investment-account',{method:'POST'})])assert.ok((await bridge(req)).status>=400)
  assert.equal(calls,1)
  const tool=createInvestmentTools('http://127.0.0.1:18620','test-token')[0]
  const result:any=await tool.execute({include_account:true},{agent:{session:{id:'test'}},callId:'account-test',signal:new AbortController().signal} as any)
  assert.equal(result.data.account.market_value.value,0);assert.equal(calls,2)
 }finally{globalThis.fetch=original}
})

test('历史成交更正即使不改变当前持仓也须展示真实成交字段与缺口',async()=>{
 const {investmentQuestion}=await import('../product/chat/investment-tools.js')
 const before={request_id:'trade-1',ticker:'513180',side:'buy',quantity:10,price:2,fees:0,traded_at:'2026-11-30T10:00:00+08:00'}
 const after={...before,quantity:20}
 const holding={ticker:'513180',quantity:120,cost_price:1.17,quantity_unit:'份',identity_status:'verified',asset_type:'fund',exchange:'SSE',instrument_key:'SSE:513180'}
 const question=investmentQuestion({command:'revision',payload:{trade_request_id:'trade-1',operation:'amend',affects_holdings:true},before:{holdings:[holding],trades:[before]},after:{holdings:[holding],trades:[after]},impact:{entry:after,gaps:[{detail:'早期成交不改变后续已确认持仓快照'}]}})
 assert.match(question,/成交数量：10 → 20 份/)
 assert.match(question,/早期成交不改变后续已确认持仓快照/)
})
