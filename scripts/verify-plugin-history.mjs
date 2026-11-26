// Controlled local acceptance only. Seed archived records before running.
import {readFile,writeFile} from 'node:fs/promises'
import assert from 'node:assert/strict'

const root=process.env.HUOHUO_SPIKE_ROOT
assert.ok(root?.startsWith('/private/tmp/huohuo-plugin-phase5-pagination'), 'Explicit isolated history acceptance root required')
const c=JSON.parse(await readFile(root+'/dsh/profiles/web/huohuo-data/instance.json'))
const {createChatTools}=await import('../lib/product/chat/tools.js')
const tools=createChatTools(`http://127.0.0.1:${c.port}`,c.user_token)
const context={agent:{session:{id:'pagination-uat'}},callId:'controlled-history',signal:new AbortController().signal}
const invoke=(name,args)=>tools.find(t=>t.name===name).execute(args,context)
const submit=await invoke('submit_quote_research',{code:'000001',question:'PHASE9_PAGINATION 单插件受控研究；全部资料合成'})
assert.equal(submit.ok,true)
const id=submit.data.execution_id
for(let i=0;i<100;i++){
 const value=await invoke('get_research',{execution_id:id})
 if(value.data.status==='succeeded')break
 assert.ok(['queued','running'].includes(value.data.status),JSON.stringify(value))
 await new Promise(r=>setTimeout(r,300))
 if(i===99)throw Error('controlled research timeout')
}
const counts={all:151,failed:65,succeeded:61,cancelled:20,interrupted:5,queued:0,running:0}, report={candidate:'0.1.0-preview.9',controlledResearch:'succeeded',pages:{}}
for(const [status,total] of Object.entries(counts)){
 let before,ids=[],sizes=[]
 do{
 const result=await invoke('list_research',{...(status==='all'?{}:{status}),...(before?{before}:{})})
 assert.equal(result.ok,true);const p=result.data
 assert.ok(p.executions.every(x=>status==='all'||x.status===status))
 ids.push(...p.executions.map(x=>x.execution_id));sizes.push(p.executions.length);before=p.next_cursor
 }while(before)
 assert.equal(ids.length,total);assert.equal(new Set(ids).size,total);report.pages[status]=sizes
}
await writeFile(root+'/pagination-evidence.json',JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify(report))
