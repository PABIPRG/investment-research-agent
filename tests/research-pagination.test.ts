import assert from 'node:assert/strict'
import {test} from 'node:test'
import {executionListQuery} from '../product/research-query.js'
import {createChatTools} from '../product/chat/tools.js'
import {read} from '../product/ui/model.js'
const id='11111111-1111-4111-8111-111111111111'
test('一次性列表按绑定关系筛选，状态与分页可组合，其他分类不开放',()=>{
  assert.equal(executionListQuery({category:'once'}),'?category=once')
  assert.equal(executionListQuery({category:'once',status:'failed',before:id}),'?status=failed&before='+id+'&category=once')
  for (const category of ['mandate', '', null, 0]) assert.throws(()=>executionListQuery({category}))
})
test('聊天和页面使用同一分页参数，旧的空参数调用继续可用',async()=>{
 const previous=globalThis.fetch,urls:string[]=[],sessions:(string|null)[]=[]
 globalThis.fetch=async(input,init)=>{sessions.push(new Headers(init?.headers).get('X-Huohuo-Chat-Session'));urls.push(String(input));return Response.json({executions:[],limit:50,has_more:false,next_cursor:null})}
 try{
  const tool=createChatTools('http://127.0.0.1:99','private').find(t=>t.name==='list_research')!
  const ctx={agent:{session:{id:'session'}},callId:'read',signal:new AbortController().signal} as any
  await tool.execute({},ctx)
  await tool.execute({status:'failed',before:id},ctx)
  await read('executions',ctx.signal,undefined,{status:'failed',before:id})
  assert.equal(urls[0],'http://127.0.0.1:99/executions')
  assert.ok(urls[1].endsWith('/executions?status=failed&before='+id))
  assert.ok(urls[2].endsWith('/executions?status=failed&before='+id))
  for(const args of [{status:'all'},{before:'../worker'},{principal:'other'},{status:null}])await assert.rejects(tool.execute(args,ctx))
  assert.equal(urls.length,3)
  assert.deepEqual(sessions,['session','session',null])
  assert.equal(executionListQuery({}),'')
 }finally{globalThis.fetch=previous}
})
test('拒绝不一致的分页回执，不让无效下一页进入页面',async()=>{
 const previous=globalThis.fetch
 try{
  for(const data of [{has_more:true,next_cursor:null},{has_more:false,next_cursor:id},{has_more:true,next_cursor:'bad'}]){
   globalThis.fetch=async()=>Response.json({executions:[],limit:50,...data})
   await assert.rejects(read('executions',new AbortController().signal),/格式/)
  }
 }finally{globalThis.fetch=previous}
})
