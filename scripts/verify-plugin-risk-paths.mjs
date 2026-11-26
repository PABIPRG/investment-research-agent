// Checks the explicitly created synthetic upgrade consumer; no existing user instance.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const root='/private/tmp/huohuo-plugin-phase5-upgrade'
const r=JSON.parse(await readFile(join(root,'runtime.json'))), c=JSON.parse(await readFile(join(r.instance,'instance.json')))
const path=join(root,'risk-proof.json'), stage=process.argv[2]
let proof=JSON.parse(await readFile(path,'utf8').catch(()=>'{}'))
async function response(url,body){return fetch(`http://127.0.0.1:${c.port}${url}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${c.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})}
async function api(url,body){const v=await response(url,body);assert.ok(v.ok,`${url}: ${v.status}`);return v.json()}
const facts=()=>api('/investment'), personal=()=>api('/personalization/read',{})
if(stage==='prepare'){
 const plans=JSON.parse(await readFile('tests/phase5-plans.json'));plans['成本冻结'][0].args.payload.effective_at=new Date().toISOString();await writeFile(join(root,'chat-plans.json'),JSON.stringify(plans),{mode:0o600})
 const code=`import sqlite3,json,sys,time,hashlib\nc=sqlite3.connect(sys.argv[1]);e={'id':'phase6-risk-news','source':'synthetic:phase6','observed_at':time.time(),'title':'合成持仓风险验收资讯','summary':'仅用于本地验收，不是真实市场信息','securities':[{'code':'600519','name':'合成持仓','exchange':'SSE'}],'evidence_ref':'synthetic:phase6'};s=json.dumps(e,ensure_ascii=False,sort_keys=True,separators=(',',':'));c.execute('INSERT OR IGNORE INTO strategy_events VALUES(?,?,?,?,?)',(sys.argv[2],e['id'],hashlib.sha256(s.encode()).hexdigest(),s,e['observed_at']));c.commit()`
 await promisify(execFile)(c.python,['-c',code,c.database,c.principal])
 proof.initial=await facts();assert.equal(proof.initial.risk_profile,null);assert.equal((await personal()).learning.enabled,false)
 proof.stages=[]
}else if(stage==='questionnaire'){
 const f=await facts();assert.equal(f.risk_profile.tier,'quick');assert.equal(f.risk_profile.answers.length,3);assert.equal(f.risk_profile_history.length,1);proof.questionnaire=f.risk_profile
}else if(stage==='adjusted'){
 const f=await facts();assert.deepEqual(f.risk_profile.answers,proof.questionnaire.answers);assert.equal(f.risk_profile.score,proof.questionnaire.score);assert.ok(f.risk_profile.manual_adjust);proof.adjusted=f.risk_profile
}else if(stage==='position'){
 const f=await facts();proof.position=f.position_risk;assert.ok(f.position_risk.plans.length);proof.positionMandates=(await api('/mandates')).items.map(x=>x.mandate.mandate_id)
 const stale=await api('/investment/preview',{command:'risk_adjust',payload:{risk_tolerance:.1,horizon_years:2}});proof.staleInvestment=stale.preview_id
 console.log(JSON.stringify(f.position_risk))
}else if(stage==='cost'){
 const f=await facts();assert.notDeepEqual(f.holdings,proof.initial.holdings)
 const before=f;const rejected=await response('/investment/commit',{preview_id:proof.staleInvestment,request_key:proof.staleInvestment});assert.equal(rejected.status,409);assert.deepEqual(await facts(),before)
 const plan=f.position_risk.plans[0];assert.equal(plan.basis_changed,true)
 for(const [side,price] of [['stop_loss',10.8],['take_profit',14.4]]){assert.equal(plan.targets[side].basis_cost,12);assert.equal(plan.targets[side].resolved_price,price);assert.equal(plan.targets[side].generation,1)}
 proof.afterCost=f;console.log(JSON.stringify(f.position_risk))
}else if(stage==='feedback'){
 const p=await personal();assert.equal(p.learning.enabled,true);assert.equal(p.learning.feedback_count,1);assert.ok(p.cards.cards.some(x=>x.feedback_sentiment==='useful'));proof.feedback=p
 assert.deepEqual((await facts()).risk_profile,proof.adjusted)
}else if(stage==='cancel-clear'){
 const p=await personal();assert.equal(p.learning.feedback_count,proof.feedback.learning.feedback_count);assert.equal(p.learning.record_count,proof.feedback.learning.record_count)
 proof.stalePersonal=(await api('/personalization/preview',{action:'learning',enabled:true})).preview_id
}else if(stage==='paused'){
 const p=await personal();assert.equal(p.learning.enabled,false);const count=p.learning.record_count
 const rejected=await response('/personalization/commit',{preview_id:proof.stalePersonal,request_key:proof.stalePersonal});assert.equal(rejected.status,409)
 const recorded=await api('/personalization/record',{request_key:'phase6-paused',session_id:'phase6-test-only',card_id:p.cards.cards[0].card_id,action:'open',surface:'assistant'});assert.equal(recorded.ignored,1);assert.equal((await personal()).learning.record_count,count)
 proof.final={facts:await facts(),personal:await personal()}
}else if(stage==='snapshot'){
 proof.final={facts:await facts(),personal:await personal()}
 assert.equal(proof.final.facts.position_risk.global_status,'disabled')
 proof.mandates=(await api('/mandates')).items.map(x=>[x.mandate.mandate_id,x.mandate.status]);assert.ok(proof.mandates.every(x=>x[1]!=='active'))
}else if(stage==='restart'){
 const plan=proof.afterCost.position_risk.plans[0];assert.equal(plan.basis_changed,true)
 for(const [side,price] of [['stop_loss',10.8],['take_profit',14.4]]){assert.equal(plan.targets[side].basis_cost,12);assert.equal(plan.targets[side].resolved_price,price);assert.equal(plan.targets[side].generation,1)}
 assert.deepEqual(await facts(),proof.final.facts)
 assert.deepEqual((await api('/mandates')).items.map(x=>[x.mandate.mandate_id,x.mandate.status]),proof.mandates)
 const p=await personal();assert.deepEqual(p.learning,proof.final.personal.learning);assert.deepEqual(p.cards.cards.map(x=>[x.card_id,x.feedback_sentiment]),proof.final.personal.cards.cards.map(x=>[x.card_id,x.feedback_sentiment]))
}else throw Error('Unknown stage')
proof.stages.push(stage);await writeFile(path,JSON.stringify(proof),{mode:0o600})
await writeFile('artifacts/single-plugin-phase6/risk-paths-report.json',JSON.stringify({status:stage==='restart'?'passed':'in-progress',candidate:'0.1.0-preview.7',sha256:'8f92ff8bc5bbb99f5f36977fdb5a5fc9c129a5b7d6ed9c516e88ad2f8d53c051',completed:proof.stages,realModel:false,realNotification:false},null,2))
console.log('PASS '+stage)
