// Explicit local fault-injection acceptance. No production credentials or remote hosts.
import assert from 'node:assert/strict'
import { readFile,writeFile,mkdir,rm,symlink,readdir,cp,chmod } from 'node:fs/promises'
import { resolve,join,dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { spawn,execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
const exec=promisify(execFile), source=fileURLToPath(new URL('../',import.meta.url))
const root='/private/tmp/huohuo-plugin-phase5-upgrade'
const real=join(source,'artifacts/huohuo-plugin-phase5-upgrade-private')
const reportDir=join(source,'artifacts/single-plugin-phase6')
const baseline=JSON.parse(await readFile(join(source,'artifacts/dsh-plugin-phase6-final/package-report.json')))
const seed=join(source,'artifacts/huohuo-plugin-phase5-private')
const profile=join(root,'dsh/profiles/web'),data=join(profile,'huohuo-data')
const installed=join(profile,'node_modules/@pab-iprg/huohuo-dsh')
const host=join(root,'host/node_modules/@deepseek-ai/dsh/lib/bin.js')
const env={PATH:join(root,'tools/node_modules/.bin')+':'+process.env.PATH,HOME:join(root,'home'),DSH_HOME:join(root,'dsh'),DSH_TELEMETRY_DISABLED:'1',TMPDIR:root,LANG:'en_US.UTF-8'}
let child, launchUrl, sidePid, log='', config
const json=async p=>JSON.parse(await readFile(p,'utf8'))
const hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex')
const results=[]
async function wait(check,label,ms=90000){for(let t=0;t<ms/100;t++){const value=await check();if(value)return value;await delay(100)}throw Error('Timed out: '+label)}
async function install(tarball){const f=join(root,'packages',hash(await readFile(tarball)).slice(0,16)+'.tgz');await cp(tarball,f);await exec(process.execPath,[host,'plugin','--profile','web','add',f],{env,cwd:root,timeout:120000,maxBuffer:4e6})}
async function start(){
 log='';launchUrl=undefined;sidePid=undefined
 child=spawn(process.execPath,[host,'--profile','web','--patch',join(root,'controlled.patch.yml'),'--host','127.0.0.1','--port','19268','--no-open'],{cwd:root,env:{...env,HUOHUO_PLUGIN_BASE_PYTHON:'/opt/homebrew/bin/python3.13',HUOHUO_PLUGIN_TEST_SIDECAR:join(source,'tests/phase6-upgrade-sidecar.py'),HUOHUO_PLUGIN_PROOF:join(root,'host-model-proof.jsonl')},stdio:['pipe','pipe','pipe']})
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{log+=chunk;launchUrl??=log.match(/http:\/\/127\.0\.0\.1:19268\/\?token=[^\s\u001b]+/)?.[0]})
 await wait(()=>launchUrl,'host URL')
 await writeFile(join(root,'runtime.json'),JSON.stringify({launchUrl,pid:child.pid,root,profile,installed,instance:data}),{mode:0o600})
}
async function ready(){await wait(async()=>{try{return(await json(join(data,'status.json'))).status==='ready'}catch{return false}},'ready',180000);config=await json(join(data,'instance.json'));sidePid=(await json(join(data,'status.json'))).pid}
async function stop(kill=false){if(!child||child.exitCode!==null||child.signalCode!==null)return;const exited=new Promise(r=>child.once('exit',r));child.kill(kill?'SIGKILL':'SIGTERM');await exited; if(sidePid)await wait(()=>{try{process.kill(sidePid,0);return false}catch{return true}},'sidecar exit',12000);await writeFile(join(root,'last-web.log'),log.replace(/\?token=[^\s\u001b]+/g,'?token=[redacted]'),{mode:0o600});child=undefined}
async function api(path,body){const response=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(response.ok,`${path}: ${response.status}`);return response.json()}
async function sql(code,args=[]){const value=await exec(config.python,['-c',code,config.database,...args],{env:{...env,PYTHONPATH:join(installed,'sidecar')}});return JSON.parse(value.stdout)}
async function snapshot(){return sql(`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps({t:c.execute('select count(*) from '+t).fetchone()[0] for t in ['executions','attempts','research_jobs']}))`)}
async function restored(){
 await rm(join(data,'fault.json'),{force:true});await rm(join(data,'fault-reached.json'),{force:true})
 await rm(config.database+'-wal',{force:true});await rm(config.database+'-shm',{force:true});await cp(join(root,'baseline.sqlite3'),config.database)
 await cp(join(root,'baseline-active.json'),join(data,'active-release.json'));await rm(join(data,'previous-release.json'),{force:true})
}
async function makeFaultPackage(){
 const stage=join(root,'test-package');await rm(stage,{recursive:true,force:true});await mkdir(stage);await exec('tar',['-xzf',baseline.tarball,'-C',stage]);const pkg=join(stage,'package')
 const manifest=await json(join(pkg,'package.json'));manifest.version='0.1.0-preview.706';await writeFile(join(pkg,'package.json'),JSON.stringify(manifest))
 await writeFile(join(pkg,'sidecar/huohuo/research_partner/migrations/900_phase6_fixture.sql'),'CREATE TABLE phase6_upgrade_fixture(value INTEGER); INSERT INTO phase6_upgrade_fixture VALUES(706);\n')
 await writeFile(join(pkg,'requirements.lock'),(await readFile(join(pkg,'requirements.lock'),'utf8'))+'\n# Controlled upgrade candidate environment identity\n')
 let code=await readFile(join(pkg,'host.js'),'utf8')
 const replace=(pattern,replacement)=>{assert.ok(pattern.test(code),'instrumentation marker missing: '+pattern);code=code.replace(pattern,replacement)}
 replace(/async command\((\w+), (\w+)\) \{/,(_,cmd,args)=>`async command(${cmd}, ${args}) { if (${args}.includes('install')) await __phase6Fault('dependency-install', this.root);`)
 replace(/await activateComponents\(this.root, release, prepared.environment\);/,"await __phase6Fault('before-activate', this.root); await activateComponents(this.root, release, prepared.environment); await __phase6Fault('after-activate', this.root);")
 replace(/await rename\(pending, path\);/,"if (path.endsWith('/active-release.json')) await __phase6Fault('active-rename', path.slice(0,-'/active-release.json'.length)); await rename(pending, path);")
 code+=`\nasync function __phase6Fault(point,root){const fs=await import('node:fs/promises');let fault;try{fault=JSON.parse(await fs.readFile(root+'/fault.json','utf8'))}catch{return}if(fault.point!==point)return;await fs.writeFile(root+'/fault-reached.json',JSON.stringify({point,pid:process.pid}),{mode:384});await new Promise(()=>{});}\n`
 await writeFile(join(pkg,'host.js'),code)
 const files={},migrations={}
 async function inventory(dir,prefix=''){for(const entry of await readdir(dir,{withFileTypes:true})){const path=prefix+entry.name;if(entry.isDirectory())await inventory(join(dir,entry.name),path+'/');else if(path!=='component-release.json'){files[path]=hash(await readFile(join(dir,entry.name)));if(/^sidecar\/huohuo\/research_partner\/migrations\/.*\.sql$/.test(path))migrations[entry.name]=files[path]}}}
 await inventory(pkg);const content={version:manifest.version,files,migrations};await writeFile(join(pkg,'component-release.json'),JSON.stringify({format:1,...content,id:hash(content)}))
 const artifact=join(root,'fault-candidate.tgz');await exec('tar',['-czf',artifact,'-C',stage,'package'],{env:{...process.env,COPYFILE_DISABLE:'1'}});return artifact
}
try{
 if(process.env.HUOHUO_MATRIX_RESUME!=='1'){
 await mkdir(real,{mode:0o700});await symlink(real,root);await mkdir(join(root,'home'));await mkdir(join(root,'packages'));await symlink(join(seed,'host'),join(root,'host'));await symlink(join(seed,'tools'),join(root,'tools'))
 await writeFile(join(root,'chat-plans.json'),await readFile(join(source,'tests/phase5-plans.json')),{mode:0o600})
 await writeFile(join(root,'controlled.patch.yml'),`- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n- id: llm-deepseek\n  disabled: true\n- id: llm-deepseek-account\n  disabled: true\n- id: llm-pi-ai\n  disabled: true\n- id: agent-default-model\n  config:\n    provider: single-plugin-fixture\n    model: A\n    reasoningEffort: deep\n- insert:\n    - id: phase6-model\n      name: ${JSON.stringify(join(source,'lib/tests/phase5-model.js'))}\n`,{mode:0o600})
 await install(baseline.tarball);await start();await ready()
 const preview=await api('/investment/preview',{command:'holding',payload:{ticker:'600519',name:'合成持仓',quantity:100,cost_price:12,effective_at:new Date().toISOString(),reason:'升级保留测试'}})
 await api('/investment/commit',{preview_id:preview.preview_id,request_key:preview.preview_id})
 const task=await api('/executions',{request_key:'phase6-upgrade-preserved',scope:{entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'quote_snapshot'},question:'合成升级保留研究'})
 await wait(async()=>{const t=await api('/executions/'+task.execution_id);return t.status==='succeeded'},'baseline research')
 const facts=await api('/investment'),counts=await snapshot();await writeFile(join(root,'baseline-facts.json'),JSON.stringify(facts),{mode:0o600});await writeFile(join(root,'baseline-counts.json'),JSON.stringify(counts),{mode:0o600});await stop()
 await sql(`import sqlite3,json,sys\ns=sqlite3.connect(sys.argv[1]);t=sqlite3.connect(sys.argv[2]);s.backup(t);t.close();s.close();print('null')`,[join(root,'baseline.sqlite3')]);await cp(join(data,'active-release.json'),join(root,'baseline-active.json'))
 }else{config=await json(join(data,'instance.json'));await restored();await install(baseline.tarball);await start();await ready();await writeFile(join(root,'baseline-facts.json'),JSON.stringify(await api('/investment')),{mode:0o600});await writeFile(join(root,'baseline-counts.json'),JSON.stringify(await snapshot()),{mode:0o600});await cp(join(data,'active-release.json'),join(root,'baseline-active.json'));await stop();}
 const facts=await json(join(root,'baseline-facts.json')),counts=await json(join(root,'baseline-counts.json'));
 const candidate=await makeFaultPackage()
 for(const point of ['dependency-install','backup-write','migration-transaction','before-activate','active-rename','after-activate']){
  await restored();if(point==='dependency-install'){const active=await json(join(root,'baseline-active.json'));for(const slot of await readdir(join(data,'environments')))if(slot!==active.environment)await rm(join(data,'environments',slot),{recursive:true,force:true});}await install(candidate);await writeFile(join(data,'fault.json'),JSON.stringify({point}),{mode:0o600});await start()
  const reached=await wait(async()=>{try{return await json(join(data,'fault-reached.json'))}catch{return false}},point,180000)
  // The PID comes from this owned test marker; it is never used to kill an unknown process.
  if(reached.pid!==child.pid)sidePid=reached.pid
  else {try{sidePid=(await json(join(data,'status.json'))).pid}catch{}}
  const beforeActive=(await json(join(data,'active-release.json'))).release.version
  await stop(true)
  if(['before-activate','active-rename','after-activate'].includes(point)){
    // Sidecar already started but ready was deliberately not recorded; prove EOF reaps it.
    const last=await json(join(data,'instance.json'));const port=last.port
    await wait(()=>new Promise(resolve=>{const socket=createConnection({host:'127.0.0.1',port});socket.once('connect',()=>{socket.destroy();resolve(false)});socket.once('error',()=>resolve(true))}),'no orphan API',12000)
  }
  const schema=await sql(`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);t=c.execute("select name from sqlite_master where name='phase6_upgrade_fixture'").fetchone();print(json.dumps({'present':bool(t),'rows':c.execute('select value from phase6_upgrade_fixture').fetchall() if t else []}))`)
  assert.equal(schema.present,!['dependency-install','backup-write','migration-transaction'].includes(point))
  assert.equal(beforeActive,point==='after-activate'?'0.1.0-preview.706':baseline.version)
  assert.deepEqual(await snapshot(),counts)
  await rm(join(data,'fault.json'));await rm(join(data,'fault-reached.json'));await start();await ready()
  assert.deepEqual(await api('/investment'),facts);assert.deepEqual(await snapshot(),counts)
  const rows=await sql(`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps(c.execute('select value from phase6_upgrade_fixture').fetchall()))`);assert.deepEqual(rows,[[706]])
  await delay(1200);assert.deepEqual(await snapshot(),counts)
  const backups=await readdir(data);assert.ok(backups.some(x=>x.startsWith('business.sqlite3.before-')&&!x.includes('.prepare-')))
  const backupCheck=await sql(`import sqlite3,json,sys,pathlib\nrows=[]\nfor p in pathlib.Path(sys.argv[1]).parent.glob('business.sqlite3.before-*'):\n if '.prepare-' in p.name:continue\n with sqlite3.connect(p) as b:rows.append({'integrity':b.execute('PRAGMA quick_check').fetchone()[0],'executions':b.execute('select count(*) from executions').fetchone()[0],'future':bool(b.execute(\"select name from sqlite_master where name in ('phase6_upgrade_fixture','partial_backup')\").fetchone())})\nprint(json.dumps(rows))`);assert.ok(backupCheck.some(x=>x.integrity==='ok'&&x.executions===counts.executions&&!x.future))
  await stop();await install(baseline.tarball);await start()
  const failed=await wait(async()=>{try{const s=await json(join(data,'status.json'));return s.status==='failed'&&s}catch{return false}},'downgrade refusal')
  assert.equal(failed.status,'failed');assert.deepEqual(await snapshot(),counts);await stop()
  await install(candidate);await start();await ready();assert.deepEqual(await snapshot(),counts);await stop()
  results.push({point,status:'passed',schema_after_kill:schema.present,active_after_kill:beforeActive,recovered_once:true,old_package_refused:true,no_replay:true})
  await writeFile(join(reportDir,'upgrade-interruptions.json'),JSON.stringify({status:'running',baseSha256:baseline.sha256,faultArtifactSha256:hash(await readFile(candidate)),fixtureOnly:true,results},null,2))
  console.log('PASS '+point)
 }
 await restored();await install(baseline.tarball);await start();await ready()
 await writeFile(join(reportDir,'upgrade-interruptions.json'),JSON.stringify({status:'passed',baseSha256:baseline.sha256,faultArtifactSha256:hash(await readFile(candidate)),fixtureOnly:true,results,counts,realModel:false,remote:false},null,2))
 console.log('PASS matrix; restored clean candidate for browser inspection on 19268')
 // Keep only the explicitly owned preview; caller stops it after browser acceptance.
 await new Promise(resolve=>child.once('exit',resolve))
}catch(error){await writeFile(join(root,'matrix-error.txt'),String(error.stack),{mode:0o600}).catch(()=>{});await stop().catch(()=>{});throw error}
