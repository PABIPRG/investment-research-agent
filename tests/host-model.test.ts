import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { LlmError, ReasoningEffortId, MessageId, ToolCallId, type StreamChunk, type LlmRuntime } from '@deepseek-ai/dsh-llm'
import { HostModelBridge } from '../product/dsh-plugin/host-model.js'
import { HostModelAdapter } from '../product/dsh-plugin/model-relay.js'
import { decodeModelStream } from '../product/dsh-plugin/model-wire.js'
import { request as httpRequest } from 'node:http'
const request = { provider: 'huohuo-host', model: 'selected', messages: [] }
const stop: StreamChunk = { type: 'finish', reason: { kind: 'stop' } }
async function setup(t: any, stream: (options: any) => AsyncIterable<StreamChunk> = async function* () { yield stop }, limits?: {callMs:number;grantMs:number;maxCalls:number}) {
  const selection = { provider: 'fixture', model: 'A', reasoningEffort: ReasoningEffortId('deep') }
  const calls: any[] = [], events: any[] = []
  const host = {
    async resolveModelInfo(provider: string, model: string) { return { provider, id: model, name: model, context: { contextWindow: 8000 }, defaultMaxTokens: 512, reasoning: { efforts: [{id:ReasoningEffortId('deep'),name:'deep'}] } } },
    async prepareCall(config: any) { calls.push(config); return { config, stream } },
  } as unknown as Pick<LlmRuntime, 'resolveModelInfo'|'prepareCall'>
  const bridge = new HostModelBridge(host, () => selection, event => events.push(event), limits)
  await bridge.listen(); t.after(() => bridge.close())
  const parent = new AbortController(), grant = bridge.grant('attempt-1', ['read_security_snapshot'], parent.signal)
  const adapter = new HostModelAdapter(bridge.url, grant.token)
  return {bridge,selection,calls,events,parent,grant,adapter}
}
async function collect(stream: AsyncIterable<StreamChunk>) { const chunks=[];for await(const chunk of stream)chunks.push(chunk);return chunks }
test('request decoding preserves Chinese characters split across transport chunks', async t => {
  let received: unknown
  const f=await setup(t,async function*(options){received=options.messages;yield stop})
  const messages=[{id:'split-utf8',role:'user',content:[{type:'text',text:'火火研究：中文证据'}]}]
  const body=Buffer.from(JSON.stringify({...request,messages})),split=body.indexOf(Buffer.from('火'))+1
  await new Promise<void>((resolve,reject)=>{
    const req=httpRequest(new URL('stream',f.bridge.url),{method:'POST',headers:{Authorization:'Bearer '+f.grant.token,'Content-Type':'application/json'}},res=>{res.resume();res.once('end',resolve);res.once('error',reject)})
    req.once('error',reject);req.write(body.subarray(0,split))
    setTimeout(()=>req.end(body.subarray(split)),30)
  })
  assert.deepEqual(received,messages)
})
test('task snapshot survives defaults change; next grant sees new model and reasoning; metadata follows snapshot', async t => {
  const f=await setup(t);f.selection.model='B';f.selection.reasoningEffort=ReasoningEffortId('low')
  assert.equal((await f.adapter.resolveModel('huohuo-host','selected')).reasoning?.defaultEffort,'deep')
  await collect(f.adapter.stream({...request, provider:'injected',model:'injected',reasoningEffort:ReasoningEffortId('injected')}))
  assert.equal(f.calls[0].model,'A');assert.equal(f.calls[0].reasoningEffort,'deep')
  const next=f.bridge.grant('attempt-2',[],f.parent.signal)
  await collect(new HostModelAdapter(f.bridge.url,next.token).stream(request));assert.equal(f.calls[1].model,'B');assert.equal(f.calls[1].reasoningEffort,'low')
})
test('stream preserves text, reasoning, tool deltas, usage and terminal reason', async t => {
  const chunks: StreamChunk[]=[{type:'block-start',index:0,blockType:'text'},{type:'text-delta',index:0,text:'汉字\nline'},{type:'block-end',index:0,block:{type:'text',text:'汉字\nline'}},{type:'reasoning-delta',index:1,text:'reason'}, {type:'tool-call-delta',index:2,id:ToolCallId('scoped'),name:'read_security_snapshot',argumentsDelta:'{}'}, {type:'usage',usage:{inputTokens:12,outputTokens:4}},stop]
  const f=await setup(t,async function*(){yield*chunks});assert.deepEqual(await collect(f.adapter.stream(request)),chunks)
})
test('missing terminal finish becomes protocol failure and raw provider exception is redacted', async t => {
  const f=await setup(t,async function*(){yield {type:'text-delta',index:0,text:'partial'}})
  const chunks=await collect(f.adapter.stream(request));assert.equal((chunks.at(-1) as any).reason.failure.code,'RELAY_PROTOCOL')
  const other=await setup(t,async function*(){throw new LlmError('secret-fixture-value https://credential.invalid','MISSING_CREDENTIAL')})
  const error=await collect(other.adapter.stream(request));assert.equal((error[0] as any).reason.failure.code,'MISSING_CREDENTIAL');assert.ok(!JSON.stringify([...error,...other.events]).includes('secret-fixture-value'))
})
test('a terminal finish without protocol completion is rejected, even with final newline', async () => {
  const bytes=new TextEncoder().encode(JSON.stringify({type:'chunk',chunk:stop})+'\n')
  const body=new ReadableStream<Uint8Array>({start(c){c.enqueue(bytes);c.close()}})
  await assert.rejects(collect(decodeModelStream(body)), {code:'RELAY_PROTOCOL'})
})
test('forbidden tools and expired capabilities never dispatch; no implicit retries', async t => {
  const f=await setup(t)
  const failed=await collect(f.adapter.stream({...request,tools:[{name:'bash',description:'forbidden',parameters:{}}]}))
  assert.equal((failed.at(-1) as any).reason.failure.code,'RELAY_FORBIDDEN');assert.equal(f.calls.length,0)
  f.grant.release();await assert.rejects(collect(f.adapter.stream(request)), {code:'RELAY_FORBIDDEN'})
  assert.equal(f.adapter.providerRetryPolicy().maxRetries,0)
})
test('SDK cancellation propagates to host request and grant can serve next noncancelled call', async t => {
  let stopped=false
  const f=await setup(t,async function*(options){try{await delay(5000,undefined,{signal:options.signal});yield stop}finally{stopped=true}})
  const abort=new AbortController();const pending=collect(f.adapter.stream({...request,signal:abort.signal}));await delay(30);abort.abort();await assert.rejects(pending)
  for(let i=0;i<30&&!stopped;i++)await delay(10)
  assert.equal(stopped,true)
})
test('timeout classifies failure; revoked parent capability cannot be used again', async t => {
  const f=await setup(t,async function*(options){await delay(5000,undefined,{signal:options.signal});yield stop},{callMs:30,grantMs:1000,maxCalls:2})
  const chunks=await collect(f.adapter.stream(request));assert.equal((chunks.at(-1) as any).reason.failure.code,'TIMEOUT')
  f.parent.abort();await assert.rejects(f.adapter.resolveModel('huohuo-host','selected'),{code:'RELAY_FORBIDDEN'})
})
test('concurrent streams on one attempt and exceeded call budget cannot multiply model calls',async t=>{
  const f=await setup(t,async function*(options){await delay(80,undefined,{signal:options.signal});yield stop},{callMs:1000,grantMs:2000,maxCalls:1})
  const first=collect(f.adapter.stream(request));await delay(20)
  await assert.rejects(collect(f.adapter.stream(request)));await first
  await assert.rejects(collect(f.adapter.stream(request)));assert.equal(f.calls.length,1)
})

test('empty selection and expired grant do not dispatch; assistant replay source maps only to the frozen host selection', async t => {
  let source: unknown
  const f = await setup(t, async function*(options) { source = options.messages[0]?.source; yield stop })
  await collect(f.adapter.stream({...request,messages:[{id:MessageId('history'),role:'assistant',content:[],source:{kind:'model',provider:'huohuo-host',model:'selected'}}]}))
  assert.deepEqual(source,{kind:'model',provider:'fixture',model:'A'})
  f.selection.model=''
  const blank=f.bridge.grant('empty',[],f.parent.signal)
  await assert.rejects(new HostModelAdapter(f.bridge.url,blank.token).resolveModel('huohuo-host','selected'),{code:'NO_MODEL'})
  assert.equal(f.calls.length,1)
  const expired=await setup(t,undefined,{callMs:1000,grantMs:30,maxCalls:1})
  await delay(50)
  await assert.rejects(expired.adapter.resolveModel('huohuo-host','selected'),{code:'RELAY_FORBIDDEN'})
  assert.equal(expired.calls.length,0)
})

test('terminal provider failure revokes the attempt even if an SDK recovery hook tries again', async t => {
  const f=await setup(t,async function*(){yield {type:'finish',reason:{kind:'error',failure:{code:'CONTEXT_WINDOW_EXCEEDED',message:'private'}}}})
  const chunks=await collect(f.adapter.stream(request))
  assert.equal((chunks.at(-1) as any).reason.failure.code,'CONTEXT_WINDOW_EXCEEDED')
  await assert.rejects(collect(f.adapter.stream(request)),{code:'RELAY_FORBIDDEN'})
  assert.equal(f.calls.length,1)
})

test('initialization diagnostics survive grant revocation and remain isolated per attempt', async t => {
  const bridge=new HostModelBridge({resolveModelInfo:async()=>{throw new LlmError('FAKE_SECRET_DO_NOT_FORWARD','NO_ADAPTER')},prepareCall:async()=>{throw Error('not called')}},()=>({provider:'missing',model:'A'}))
  await bridge.listen();t.after(()=>bridge.close())
  const parent=new AbortController(), first=bridge.grant('first',[],parent.signal), other=bridge.grant('other',[],parent.signal)
  await assert.rejects(new HostModelAdapter(bridge.url,first.token).resolveModel('huohuo-host','selected'),{code:'NO_ADAPTER'})
  assert.deepEqual(first.failure(),{code:'NO_ADAPTER',message:'所选模型服务未安装或未启用。请打开账号菜单 → 设置 → 模型，选择已启用的模型服务；需要该服务时先在 DSH 安装并启用对应适配器。配置后由你确认重新执行。'})
  assert.equal(other.failure(),undefined)
  assert.ok(!JSON.stringify(first.failure()).includes('FAKE_SECRET'))
})

test('non-cooperative adapter waits terminate at the bridge deadline, including late failures', async t => {
  for (const phase of ['info', 'prepare', 'stream'] as const) await t.test(phase, async t => {
    let rejectLate!: (error: Error) => void
    const stuck = new Promise<never>((_, reject) => { rejectLate = reject })
    const host = {
      resolveModelInfo: async () => phase === 'info' ? stuck : {provider:'fixture',id:'A',name:'A'},
      prepareCall: async () => phase === 'prepare' ? stuck : {config:{provider:'fixture',model:'A'},stream:async function*(){await stuck;yield stop}},
    } as unknown as Pick<LlmRuntime,'resolveModelInfo'|'prepareCall'>
    const bridge = new HostModelBridge(host,()=>({provider:'fixture',model:'A'}),()=>{}, {callMs:30,grantMs:2000,maxCalls:2})
    await bridge.listen();t.after(()=>bridge.close())
    const grant=bridge.grant('non-cooperative',[],new AbortController().signal)
    const adapter=new HostModelAdapter(bridge.url,grant.token)
    let settled=false
    const result=(phase==='info' ? adapter.resolveModel('huohuo-host','selected').then(()=>undefined,e=>e.code)
      : collect(adapter.stream(request)).then(chunks=>(chunks.at(-1) as any).reason.failure?.code))
      .then(code=>{settled=true;return code})
    try {
      await delay(150)
      assert.equal(settled,true,'bridge must stop waiting even when the adapter ignores abort')
      assert.equal(await result,'TIMEOUT')
      await assert.rejects(adapter.resolveModel('huohuo-host','selected'),{code:'RELAY_FORBIDDEN'})
    } finally {
      rejectLate(new Error('PRIVATE_LATE_FAILURE'))
      await result
    }
  })
})

test('parent cancellation fences late success and a new attempt still runs', async t => {
  let entered!:()=>void, release!:()=>void, calls=0, cleaned=false
  const started=new Promise<void>(r=>{entered=r}), held=new Promise<void>(r=>{release=r})
  const f=await setup(t,async function*(){
    if (++calls===1) {
      try { entered();await held;yield {type:'text-delta',index:0,text:'LATE_SUCCESS_MUST_NOT_APPEAR'} as StreamChunk }
      finally { cleaned=true }
    }
    yield stop
  })
  const pending=collect(f.adapter.stream(request))
  await started;f.parent.abort()
  try {
    const result=await Promise.race([pending,delay(300).then(()=>{throw Error('cancel did not finish')})])
    assert.equal((result.at(-1) as any).reason.failure.code,'ABORTED')
    release();await delay(20)
    assert.equal(cleaned,true)
    assert.ok(!JSON.stringify(result).includes('LATE_SUCCESS'))
    assert.ok(!f.events.some(e=>e.kind==='model.finished'))
    const next=f.bridge.grant('next-after-cancel',[],new AbortController().signal)
    assert.deepEqual(await collect(new HostModelAdapter(f.bridge.url,next.token).stream(request)),[stop])
    assert.equal(calls,2)
  } finally { release();await pending }
})

test('incomplete request bodies are bounded and never dispatch a model', async t => {
  const f=await setup(t,undefined,{callMs:40,grantMs:1000,maxCalls:2})
  let finished=false
  const connection=httpRequest(new URL('stream',f.bridge.url),{method:'POST',headers:{Authorization:'Bearer '+f.grant.token,'Content-Length':'1000'}})
  connection.on('error',()=>{});connection.on('response',response=>response.resume())
  connection.on('close',()=>{finished=true});connection.write('{')
  t.after(()=>connection.destroy())
  await delay(180)
  assert.equal(finished,true);assert.equal(f.calls.length,0)
  assert.equal(f.grant.failure()?.code,'TIMEOUT')
})
