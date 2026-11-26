// Explicit isolated controlled-model verification. Never selects an existing user instance.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.match(root??'',/^\/private\/tmp\/huohuo-plugin-phase5-boundary[0-9a-z-]*$/)
const json=async path=>JSON.parse(await readFile(path,'utf8'))
const runtime=await json(root+'/runtime.json'),config=await json(runtime.instance+'/instance.json')
const artifact=await json('artifacts/dsh-plugin-boundary/package-report.json')
const auth=await fetch(runtime.launchUrl,{redirect:'manual'})
const cookie=auth.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');assert.ok(cookie)
async function control(body){const response=await fetch(new URL('/api/huohuo-phase3-test',runtime.launchUrl),{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify(body)});assert.ok(response.ok)}
async function api(path,body){const response=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+config.user_token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(response.ok,`${path}: ${response.status}`);return response.json()}
async function terminal(id){for(let i=0;i<220;i++){const task=await api('/executions/'+id);if(!['queued','running'].includes(task.status))return task;await delay(500)}throw Error('task exceeded acceptance deadline')}
const lateCount=async()=>{try{return (await readFile(root+'/host-model-proof.jsonl.late','utf8')).split('\n').filter(Boolean).length}catch{return 0}}
const priorLate=await lateCount()
await control({release:false})
const body={request_key:'boundary-timeout-'+crypto.randomUUID(),scope:{entity_id:'SEC:CN:A:000001',exchange:'SZSE',operation:'quote_snapshot'},question:'PHASE10_IGNORE_ABORT 故意不配合取消的受控研究'}
const started=Date.now(),task=await api('/executions',body)
try {
 const failed=await terminal(task.execution_id),elapsed=Date.now()-started
 assert.equal(failed.status,'failed');assert.match(failed.result.error,/\[TIMEOUT\]/)
 assert.ok(elapsed>=59000&&elapsed<95000,`elapsed ${elapsed}`)
 assert.equal((await api('/executions',body)).execution_id,task.execution_id)
 await control({release:true})
 for(let i=0;i<30;i++){if(await lateCount()>priorLate)break;await delay(100);if(i===29)throw Error('late provider did not return')}
 await delay(300)
 const after=await api('/executions/'+task.execution_id)
 assert.deepEqual(after,failed);assert.ok(!JSON.stringify(after).includes('LATE_SUCCESS'))
 const next=await api('/executions',{...body,request_key:'boundary-next-'+crypto.randomUUID(),question:'PHASE10_NEXT 受控模型正常研究'})
 const completed=await terminal(next.execution_id);assert.equal(completed.status,'succeeded')
 const report={status:'passed',candidate:artifact.version,sha256:artifact.sha256,elapsedMs:elapsed,timeout:failed.result.error,lateResultDiscarded:true,nextTask:'succeeded',ids:[task.execution_id,next.execution_id],realModel:false}
 await writeFile(root+'/boundary-evidence.json',JSON.stringify(report,null,2),{mode:0o600})
 console.log(JSON.stringify({...report,ids:undefined}))
} finally {await control({release:true})}
