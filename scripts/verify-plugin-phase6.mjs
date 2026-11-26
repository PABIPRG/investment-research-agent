// Operates only on the explicit phase-five controlled consumer being upgraded.
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
const root = process.env.HUOHUO_SPIKE_ROOT
assert.ok(root && (resolve(root).startsWith('/private/tmp/huohuo-plugin-phase5') || resolve(root) === resolve('artifacts/huohuo-plugin-phase5-private')))
const r = JSON.parse(await readFile(join(root,'runtime.json')))
const c = JSON.parse(await readFile(join(r.instance,'instance.json')))
const artifact = JSON.parse(await readFile('artifacts/dsh-plugin-phase6/package-report.json'))
const component = JSON.parse(await readFile(join(r.installed,'component-release.json')))
assert.equal(component.version,artifact.version)
for (const [file,digest] of Object.entries(component.files)) assert.equal(createHash('sha256').update(await readFile(join(r.installed,file))).digest('hex'),digest,file)
async function api(path,body) {
 const response=await fetch(`http://127.0.0.1:${c.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${c.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})
 assert.ok(response.ok,`${path}: ${response.status}`);return response.json()
}
const proofFile=join(root,'host-model-proof.jsonl')
const lines=async()=> (await readFile(proofFile,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse)
const before=(await lines()).length
const body={request_key:'phase6-final-bounded-research',scope:{entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'quote_snapshot'},question:'解释第六阶段合成报价与证据限制。'}
const task=await api('/executions',body)
assert.equal((await api('/executions',body)).execution_id,task.execution_id)
let result
for(let i=0;i<120;i++){result=await api('/executions/'+task.execution_id);if(!['queued','running'].includes(result.status))break;await delay(500)}
assert.equal(result.status,'succeeded',JSON.stringify(result.result))
const evidence=await api('/executions/'+task.execution_id+'/evidence');assert.ok(evidence.length)
const records=(await lines()).slice(before).filter(x=>x.tools?.length===1&&x.tools[0]==='read_security_snapshot')
assert.ok(records.length>=6)
assert.ok(records.every(x=>x.pid===r.pid&&x.model==='A'&&x.provider==='single-plugin-fixture'))
for(const name of ['bash','web_fetch','subagent','write'])assert.ok(records.at(-1).calls.some(x=>x.id===name&&x.error))
const events=await api('/executions/'+task.execution_id+'/events')
await writeFile(join(root,'phase6-research-snapshot.json'),JSON.stringify({id:task.execution_id,result:result.result,events:events.length}),{mode:0o600})
await mkdir('artifacts/single-plugin-phase6',{recursive:true})
await writeFile('artifacts/single-plugin-phase6/background-report.json',JSON.stringify({status:'passed',sha256:artifact.sha256,filesVerified:Object.keys(component.files).length,hostModel:'single-plugin-fixture/A',modelCalls:records.length,evidence:evidence.length,forbiddenTools:['bash','web_fetch','subagent','write'],realModel:false},null,2)+'\n')
console.log('PASS: trimmed installed package → SDK → host model A → scoped evidence/result; four forbidden tools denied.')
