// Explicit local phase-seven consumer. No existing user homes, credentials or remote hosts.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir,symlink,stat,readdir} from 'node:fs/promises'
import {join,resolve,basename} from 'node:path'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
const exec=promisify(execFile), root=process.env.HUOHUO_STABILITY_ROOT ?? '/private/tmp/huohuo-plugin-phase5-stability'
assert.match(root,/^\/private\/tmp\/huohuo-plugin-phase5-[a-z0-9-]+$/)
const out=resolve(process.env.HUOHUO_STABILITY_REPORT ?? 'artifacts/single-plugin-phase7');assert.ok(out.startsWith(resolve('artifacts')+'/'));await mkdir(out,{recursive:true})
const minutes=Number(process.env.HUOHUO_STABILITY_MINUTES ?? 15);assert.ok(Number.isFinite(minutes)&&minutes>=15&&minutes<=1440)
const json=async p=>JSON.parse(await readFile(p,'utf8'))
const artifact=await json('artifacts/dsh-plugin-phase7/package-report.json')
assert.equal(createHash('sha256').update(await readFile(artifact.tarball)).digest('hex'),artifact.sha256)
if(process.argv[2]==='setup'){
 const actual=resolve('artifacts',basename(root)+'-private');await mkdir(actual,{mode:0o700});await symlink(actual,root)
 await mkdir(join(root,'home'),{mode:0o700});await mkdir(join(root,'packages'),{mode:0o700})
 for(const dir of ['host','tools'])await symlink(resolve('artifacts/huohuo-plugin-phase5-private',dir),join(root,dir))
 await exec(process.execPath,['scripts/plugin-consumer-control.mjs','install',artifact.tarball],{env:{...process.env,HUOHUO_SPIKE_ROOT:root}})
 console.log('PASS fresh isolated consumer installed');process.exit(0)
}
const runtime=await json(join(root,'runtime.json')), config=await json(join(runtime.instance,'instance.json'))
const auth=await fetch(runtime.launchUrl,{redirect:'manual'}),cookie=auth.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');assert.ok(cookie)
async function api(path,body){const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(r.ok,`${path}: ${r.status}`);return r.json()}
async function select(model){const r=await fetch(new URL('/api/huohuo-phase3-test',runtime.launchUrl),{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({model})});assert.ok(r.ok);return r.json()}
async function wait(check,label){for(let i=0;i<300;i++){const v=await check();if(v)return v;await delay(200)}throw Error('Timeout '+label)}
const scope={entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'quote_snapshot'}, results=[]
async function create(marker){const body={request_key:'phase7-'+crypto.randomUUID(),scope,question:marker};const t=await api('/executions',body);assert.equal((await api('/executions',body)).execution_id,t.execution_id);return {...t,body}}
async function finish(task,status){const t=await wait(async()=>{const x=await api('/executions/'+task.execution_id);return !['queued','running'].includes(x.status)&&x},task.body.question);assert.equal(t.status,status,JSON.stringify(t.result));assert.equal((await api('/executions',task.body)).execution_id,t.execution_id);results.push({id:t.execution_id,status,result:t.result});return t}
async function counts(){const {stdout}=await exec(config.python,['-c',`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps({t:c.execute('select count(*) from '+t).fetchone()[0] for t in ['executions','attempts','research_jobs']}))`,config.database]);return JSON.parse(stdout)}
if(process.argv[2]==='diagnostics'){
 await select('missing-adapter');const absent=await finish(await create('PHASE7_NO_ADAPTER'),'failed');assert.match(absent.result.error,/\[NO_ADAPTER\].*设置 → 模型/);assert.equal(absent.result.failure_code,'model_configuration')
 const sid='phase7-mandate-'+Date.now(),resolved=await api('/entities/resolve',{query:'600519股票',session_id:sid});const confirmed=await api('/entities/confirm',{session_id:sid,snapshot_id:resolved.snapshot_id,version:resolved.version,choices:{[resolved.mentions[0].mention_id]:scope.entity_id},source_call:sid})
 const m=await api('/mandates',{session_id:sid,confirmation_id:confirmed.confirmations[0].confirmation_id,request_key:sid,scope,goal:'阶段七：受控模型配置失败与恢复',contact_note:'仅本地合成验证，不发送外部通知'}),mid=m.mandate.mandate_id
 const failed=await wait(async()=>{const x=await api('/mandates/'+mid);return x.failure_handling&&x},'mandate diagnostic');assert.equal(failed.failure_handling.reason_code,'model_configuration');assert.match(failed.failure_handling.next_step,/设置 → 模型/)
 await select('A')
 for(const code of ['MISSING_CREDENTIAL','RATE_LIMIT','NETWORK']){const x=await finish(await create('PHASE3_'+code),'failed');assert.match(x.result.error,new RegExp(code));assert.ok(!JSON.stringify(x).includes('FAKE_SECRET'))}
 await finish(await create('PHASE7_RECOVERED'),'succeeded')
 await writeFile(join(root,'diagnostics.json'),JSON.stringify({results,mid}),{mode:0o600})
 await writeFile(join(out,'diagnostics.json'),JSON.stringify({status:'passed',sha256:artifact.sha256,checks:results.map(x=>({status:x.status,error:x.result?.error})),mandateReason:failed.failure_handling.reason_code,realModel:false},null,2))
 console.log('PASS diagnostics, redaction and recovery; failed mandate retained for browser')
}else if(process.argv[2]==='soak'){
 const started=Date.now(),samples=[],runs=[],duration=minutes*60*1000
 async function resources(){
  const {stdout}=await exec('ps',['-axo','pid=,ppid=,rss=']);const rows=stdout.trim().split('\n').map(x=>x.trim().split(/\s+/).map(Number));const ids=new Set([runtime.pid]);for(let i=0;i<8;i++)for(const [pid,parent]of rows)if(ids.has(parent))ids.add(pid)
  const owned=rows.filter(x=>ids.has(x[0]));const fds=await exec('lsof',['-p',String(runtime.pid),'-F','f']);const state=await json(join(runtime.instance,'status.json'));assert.equal(state.status,'ready');assert.ok(ids.has(state.pid))
  const files=async dir=>{let n=0,bytes=0;for(const e of await readdir(dir,{withFileTypes:true})){if(e.isSymbolicLink())continue;const p=join(dir,e.name);if(e.isDirectory()){const sub=await files(p);n+=sub.n;bytes+=sub.bytes}else{n++;bytes+=(await stat(p)).size}}return {n,bytes}}
  const storage=await files(runtime.instance), logFiles={}
  for(const file of ['web.log','host-model-proof.jsonl','chat-proof.jsonl']){try{logFiles[file]=(await stat(join(root,file))).size}catch(e){if(e.code!=='ENOENT')throw e}}
  for(const file of ['prepare.log','sidecar.log','observations.jsonl','model-observations.jsonl']){try{logFiles['business/'+file]=(await stat(join(runtime.instance,file))).size}catch(e){if(e.code!=='ENOENT')throw e}}
  const databaseBytes=(await stat(config.database)).size
  return {elapsedMs:Date.now()-started,hostRssKiB:owned.find(x=>x[0]===runtime.pid)[2],sidecarRssKiB:owned.find(x=>x[0]===state.pid)[2],processes:owned.length,rssKiB:owned.reduce((a,x)=>a+x[2],0),hostFds:fds.stdout.split('\n').filter(x=>/^f\d/.test(x)).length,storage,logFiles,databaseBytes,counts:await counts()}
 }
 await select('A');let cycle=0
 while(Date.now()-started<duration){
  const marker=cycle%3===0?'PHASE3_RATE_LIMIT':cycle%3===1?'PHASE3_CANCEL':'PHASE7_STABLE'
  const task=await create(marker)
  if(marker==='PHASE3_CANCEL'){
   const running=await wait(async()=>{const t=await api('/executions/'+task.execution_id);return t.status==='running'&&t},'running cancel')
   await delay(600);await api('/executions/'+task.execution_id+'/cancel',{request_key:task.body.request_key+'-cancel',expected_revision:running.revision})
  }
  const done=await finish(task,marker==='PHASE3_CANCEL'?'cancelled':marker==='PHASE3_RATE_LIMIT'?'failed':'succeeded');runs.push({id:done.execution_id,status:done.status})
  await Promise.all(Array.from({length:6},async()=>{const login=await fetch(runtime.launchUrl,{redirect:'manual'});const ck=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');const r=await fetch(new URL('/api/huohuo/investment',runtime.launchUrl),{headers:{Cookie:ck,'X-Huohuo-Instance':config.principal}});assert.equal(r.status,200)}))
  await delay(1500);samples.push(await resources());assert.ok(samples.at(-1).processes<=3,'idle SDK child remained');
  await writeFile(join(root,'soak-progress.json'),JSON.stringify({started,cycles:++cycle,samples,runs}),{mode:0o600});console.log('PASS cycle '+cycle+' '+marker)
  const until=Math.min(started+duration,started+cycle*30000);while(Date.now()<until)await delay(Math.min(10000,until-Date.now()))
 }
 const base=samples[Math.min(2,samples.length-1)],last=samples.at(-1);assert.ok(last.hostRssKiB-base.hostRssKiB<128*1024,'host RSS growth exceeded 128 MiB');assert.ok(last.hostFds-base.hostFds<20,'host descriptor growth');assert.ok(last.storage.bytes-base.storage.bytes<64*1024*1024,'business storage grew by more than 64 MiB');assert.equal(last.processes,2,'idle descendants must be host and sidecar only');
 const late=samples.filter(x=>x.elapsedMs>=duration/2),median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]}
 const lateRssGrowthKiB=median(late.slice(-10).map(x=>x.hostRssKiB))-median(late.slice(0,10).map(x=>x.hostRssKiB))
 assert.ok(lateRssGrowthKiB<64*1024,'late host RSS median growth exceeded 64 MiB')
 assert.ok(Math.max(...samples.map(x=>x.hostRssKiB))<1024*1024,'host RSS exceeded 1 GiB')
 assert.ok(last.sidecarRssKiB-base.sidecarRssKiB<64*1024,'sidecar RSS growth exceeded 64 MiB')
 for(const [file,bytes]of Object.entries(last.logFiles))assert.ok(bytes-(base.logFiles[file]??0)<16*1024*1024,'log growth exceeded 16 MiB: '+file)
 const before=await counts();await delay(3000);assert.deepEqual(await counts(),before)
 await writeFile(join(root,'soak-final.json'),JSON.stringify({results,counts:before}),{mode:0o600})
 await writeFile(join(out,'stability.json'),JSON.stringify({status:'passed',sha256:artifact.sha256,durationMs:Date.now()-started,requestedMinutes:minutes,cycles:cycle,concurrentAuthenticatedReads:6,lateRssGrowthKiB,samples,realModel:false,longTermSoak:false},null,2));console.log('PASS '+minutes+' minute bounded stability')
}else if(['after-reload','after-recovery'].includes(process.argv[2])){
 const saved=await json(join(root,'soak-final.json')),expected={...saved.counts}
 if(process.argv[2]==='after-recovery'){
  expected.executions++;expected.attempts++
  const held=await json(join(root,'host-crash-evidence.json'));assert.equal((await api('/executions/'+held.execution_id)).status,'interrupted')
 }
 assert.deepEqual(await counts(),expected)
 for(const t of saved.results){const current=await api('/executions/'+t.id);assert.equal(current.status,t.status);assert.deepEqual(current.result,t.result)}
 const {stdout}=await exec(config.python,['-c',`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps({'integrity':c.execute('pragma quick_check').fetchall(),'foreign_keys':c.execute('pragma foreign_key_check').fetchall(),'active':c.execute("select count(*) from executions where status in ('queued','running')").fetchone()[0],'duplicate_attempts':c.execute('select count(*) from (select execution_id from attempts group by execution_id having count(*)>1)').fetchone()[0],'raw_secret':c.execute("select count(*) from executions where result like '%FAKE_SECRET%'").fetchone()[0]}))`,config.database]);const integrity=JSON.parse(stdout)
 assert.deepEqual(integrity,{integrity:[['ok']],foreign_keys:[],active:0,duplicate_attempts:0,raw_secret:0})
 await writeFile(join(out,process.argv[2]+'-integrity.json'),JSON.stringify({status:'passed',sha256:artifact.sha256,counts:expected,...integrity},null,2))
 console.log('PASS persisted outcomes and no replay')
}else throw Error('Expected setup, diagnostics, soak, after-reload or after-recovery')
