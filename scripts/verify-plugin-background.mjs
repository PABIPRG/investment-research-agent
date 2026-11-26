// Phase-four acceptance uses only this fresh local fixture, never a user instance.
import assert from 'node:assert/strict'
import {readFile,writeFile,rename} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.ok(root?.startsWith('/private/tmp/huohuo-plugin-phase4'))
const runtime=JSON.parse(await readFile(join(root,'runtime.json'),'utf8'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'))
const controlPath=join(runtime.instance,'test-control.json')
let control=JSON.parse(await readFile(controlPath,'utf8').catch(()=>'{}'))
async function setControl(value){control={...control,...value};await writeFile(controlPath+'.tmp',JSON.stringify(control),{mode:0o600});await rename(controlPath+'.tmp',controlPath)}
async function api(path,body,role='user'){
 const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${config[role+'_token']}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
 const value=await r.json();assert.ok(r.ok,`${path}: ${r.status} ${JSON.stringify(value)}`);return value
}
async function wait(check,label,seconds=90){for(let i=0;i<seconds*4;i++){const value=await check();if(value)return value;await delay(250)}throw Error('Timed out: '+label)}
async function jsonl(path){return (await readFile(path,'utf8').catch(()=>'')).trim().split('\n').filter(Boolean).map(JSON.parse)}
const sideProof=()=>jsonl(join(runtime.instance,'phase4-sidecar-proof.jsonl'))
const modelProof=()=>jsonl(join(root,'host-model-proof.jsonl'))
const evidencePath=join(root,'phase4-evidence.json')
if(process.argv.includes('--restart')){
 const before=JSON.parse(await readFile(evidencePath,'utf8'))
 const count=(await modelProof()).length,sendCount=(await sideProof()).filter(x=>x.kind==='simulated-send').length
 const view=await api('/strategies');assert.equal(view.strategies.length,before.strategies);assert.equal(view.suggestions.length,before.suggestions)
 for(const row of before.executions){const current=await api('/executions/'+row.execution_id);assert.equal(current.status,row.status);assert.deepEqual(current.result,row.result);assert.equal((await api('/executions/'+row.execution_id+'/events')).length,row.events)}
 await delay(3000);assert.equal((await modelProof()).length,count);assert.equal((await sideProof()).filter(x=>x.kind==='simulated-send').length,sendCount)
 await writeFile(join(root,'phase4-restart-evidence.json'),JSON.stringify({passed:true,executions:before.executions.length,model_replay:false,delivery_replay:false}),{mode:0o600});console.log('PASS: background state persisted; no model or unknown-delivery replay.');process.exit(0)
}
const key=Date.now(),scope={entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'quote_snapshot'}
let mid,uncertainMid,unknownSends
if(!process.argv.includes('--resume-strategy')){
await setControl({price:12.1,source_fail:false,delivery:'accepted',offset:0})
await api('/notifications/config',{expected_revision:0,enabled:true,channels:['app','wecom'],timezone:'Asia/Shanghai',quiet_hours:null,external:{wecom:{key:'synthetic-phase4-no-external-send'}}})
async function createMandate(label){
 const session_id='phase4-'+key+'-'+label
 const resolved=await api('/entities/resolve',{query:'600519股票',session_id})
 const confirmed=await api('/entities/confirm',{session_id,snapshot_id:resolved.snapshot_id,version:resolved.version,choices:{[resolved.mentions[0].mention_id]:scope.entity_id},source_call:session_id})
 const body={session_id,confirmation_id:confirmed.confirmations[0].confirmation_id,request_key:session_id,goal:'合成阶段四：持续跟进报价 '+label,scope,contact_note:'合成渠道验证'}
 const created=await api('/mandates',body),mid=created.mandate.mandate_id
 assert.equal((await api('/mandates',body)).mandate.mandate_id,mid)
 await api('/mandates/'+mid+'/revise',{request_key:session_id+'-channels',expected_revision:1,expected_generation:0,goal:body.goal,scope,contact_note:body.contact_note,contact_channels:['app','wecom']})
 return mid
}
mid=await createMandate('baseline')
await wait(async()=>{const m=await api('/mandates/'+mid);return m.baseline?.summary&&m},'mandate baseline')
await wait(async()=>(await sideProof()).some(x=>x.kind==='simulated-send'&&x.mode==='accepted'),'simulated accepted notification')
console.log('PASS: mandate confirmation → baseline → qualified simulated delivery')
const before=(await api('/mandates/'+mid)).results.length
await setControl({price:13.4})
await wait(async()=>(await api('/mandates/'+mid)).results.length>before,'source change review')
await delay(2000)
const stable=(await api('/mandates/'+mid)).results.length
await delay(2000);assert.equal((await api('/mandates/'+mid)).results.length,stable)
await setControl({source_fail:true})
await wait(async()=>(await sideProof()).some(x=>x.kind==='discovery'&&x.status==='error'),'source error')
assert.equal((await api('/mandates/'+mid)).baseline.status,'succeeded')
await setControl({source_fail:false,delivery:'unknown'})
uncertainMid=await createMandate('uncertain')
await wait(async()=>(await api('/notifications')).items.some(x=>x.channel==='wecom'&&x.status==='unknown'),'unknown receipt')
unknownSends=(await sideProof()).filter(x=>x.kind==='simulated-send'&&x.mode==='unknown').length
await delay(2200)
const uncertain=(await sideProof()).filter(x=>x.kind==='simulated-send'&&x.mode==='unknown')
assert.equal(new Set(uncertain.map(x=>x.decision_id+':'+x.channel)).size,uncertain.length)
unknownSends=uncertain.length
} else {
 const items=(await api('/mandates')).items
 mid=items.find(x=>x.revision.goal.endsWith('baseline')).mandate.mandate_id
 uncertainMid=items.find(x=>x.revision.goal.endsWith('uncertain')).mandate.mandate_id
 const uncertain=(await sideProof()).filter(x=>x.kind==='simulated-send'&&x.mode==='unknown');unknownSends=uncertain.length
 assert.equal(new Set(uncertain.map(x=>x.decision_id+':'+x.channel)).size,uncertain.length)
}
console.log('PASS: source version change/duplicate/error and unknown receipt without resend')
async function strategy(action,payload){const request_key=`phase4-${key}-${action}-${crypto.randomUUID()}`,session_id='phase4-strategy';const preview=await api('/strategies/prepare',{session_id,action,payload,request_key});return api('/strategies/commit',{session_id,preview_id:preview.preview_id,request_key})}
const created=await strategy('create',{name:'阶段四合成动量',kind:'momentum',params:{n:5},securities:[{code:'600519',name:'贵州茅台'}],direction:'其他',rationale:'仅合成验证'})
let view=await api('/strategies')
const fields=['revision','enabled','daily_time','strategy_ids','actions','retest_days','lookback_days','event_candidates','archive_recall']
const policy=Object.fromEntries(fields.map(k=>[k,view.automation[k]]))
await strategy('schedule',{...policy,enabled:true,daily_time:'17:00',strategy_ids:[created.strategy.id],event_candidates:true})
view=await api('/strategies')
const next=typeof view.automation.next_at==='number'?view.automation.next_at:Date.parse(view.automation.next_at)/1000
assert.ok(Number.isFinite(next))
// Controlled clock jump only after prior work drained; production scheduling is unchanged.
for(const id of [mid,uncertainMid]){const m=await api('/mandates/'+id);await api('/mandates/'+id+'/pause',{request_key:`phase4-${key}-pause-${id}`,expected_revision:m.mandate.current_revision,expected_generation:m.generation})}
await delay(1500)
await setControl({offset:next-Date.now()/1000+2})
await wait(async()=>{const v=await api('/strategies');return v.suggestions.length>0&&v.background_jobs.length>=3&&v.background_jobs.every(x=>!['pending','running'].includes(x.status))&&v},'scheduled strategy computation and model candidate')
view=await api('/strategies');assert.equal(view.strategies.length,1);assert.equal(view.suggestions.length,1);assert.ok(!view.runs.some(x=>x.action==='apply'))
const calls=await modelProof(),planners=calls.filter(x=>x.tools.length===0)
assert.ok(planners.length>=2);assert.ok(planners.some(x=>x.calls.some(c=>c.id==='forbidden-write'&&c.error)))
console.log('PASS: scheduled strategy calculations and host-model candidate staged; forbidden write rejected')
// Hold one real research SDK while the independent strategy consumer completes another candidate.
const held=await api('/executions',{request_key:`phase4-${key}-held`,scope,question:'PHASE3_CANCEL 受控并行性检查'})
await wait(async()=>(await modelProof()).some(x=>x.question==='PHASE3_CANCEL'),'held research dispatch')
const event={id:`phase4-parallel-${key}`,source:'synthetic:phase4',observed_at:Date.now()/1000+control.offset,title:'合成并行候选',summary:'研究等待期间策略继续',securities:[{code:'600519',name:'贵州茅台'}],evidence_ref:'synthetic:phase4-parallel'}
await api('/worker/strategies/events',{events:[event]},'worker')
await wait(async()=>(await api('/strategies')).suggestions.length===2,'strategy proceeds while research held')
assert.equal((await api('/executions/'+held.execution_id)).status,'running')
await api('/worker/strategies/events',{events:[{...event,id:`phase4-cancel-${key}`,title:'PHASE3_HOLD 合成策略取消'}]},'worker')
await wait(async()=>(await modelProof()).some(x=>x.question==='PHASE3_HOLD'&&x.tools.length===0),'held strategy dispatch')
// Stop the plan through the same confirmed domain command; no future work is silently authorized.
view=await api('/strategies');await strategy('schedule',{...Object.fromEntries(fields.map(k=>[k,view.automation[k]])),enabled:false})
view=await wait(async()=>{const v=await api('/strategies');return v.planner_jobs.every(x=>!['pending','running'].includes(x.status))&&v},'strategy cancellation')
assert.equal(view.suggestions.length,2)
const heldState=await api('/executions/'+held.execution_id)
await api('/executions/'+held.execution_id+'/cancel',{request_key:`phase4-${key}-cancel`,expected_revision:heldState.revision})
await wait(async()=>(await readFile(join(root,'host-model-proof.jsonl.cancelled'),'utf8').catch(()=>'' )).includes('cancelled'),'research SDK stopped')
console.log('PASS: independent strategy progress during held research; plan stop cancels held strategy without accepting late candidate')
const executionIds=new Set([...view.background_jobs,...view.planner_jobs].map(x=>x.execution_id).filter(Boolean))
for(const id of [mid,uncertainMid]){const m=await api('/mandates/'+id);for(const e of m.executions??[])executionIds.add(e.execution_id)}
executionIds.add(held.execution_id)
const executions=[]
for(const id of executionIds){const e=await api('/executions/'+id);executions.push({...e,events:(await api('/executions/'+id+'/events')).length})}
assert.ok(!(await sideProof()).some(x=>x.kind==='blocked-network'),'test attempted forbidden real source')
await writeFile(evidencePath,JSON.stringify({passed:true,real_model:'not-tested',real_delivery:false,mandates:[mid,uncertainMid],strategies:view.strategies.length,suggestions:view.suggestions.length,executions,unknownSends,background:view.background_jobs,planner:view.planner_jobs,notifications:(await api('/notifications')).items,model_calls:calls.length},null,2),{mode:0o600})
console.log('PASS: phase-four controlled background acceptance; no external calls or real credentials.')
