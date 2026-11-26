// Phase-eight local consecutive-upgrade acceptance. Fixture packages are never release artifacts.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir,symlink,cp,readdir,rm,stat} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
const exec=promisify(execFile), source=resolve('.'),root='/private/tmp/huohuo-plugin-phase5-series8'
const real=join(source,'artifacts/huohuo-plugin-phase5-series8-private'),out=join(source,'artifacts/single-plugin-phase8')
const profile=join(root,'dsh/profiles/web'),data=join(profile,'huohuo-data'),installed=join(profile,'node_modules/@pab-iprg/huohuo-dsh')
const json=async p=>JSON.parse(await readFile(p,'utf8')),hash=x=>createHash('sha256').update(typeof x==='string'||Buffer.isBuffer(x)?x:JSON.stringify(x)).digest('hex')
const base=await json('artifacts/dsh-plugin-phase7/package-report.json');assert.equal(hash(await readFile(base.tarball)),base.sha256)
const env={PATH:join(root,'tools/node_modules/.bin')+':'+process.env.PATH,HOME:join(root,'home'),DSH_HOME:join(root,'dsh'),DSH_TELEMETRY_DISABLED:'1',TMPDIR:root,LANG:'en_US.UTF-8'}
const host=join(root,'host/node_modules/@deepseek-ai/dsh/lib/bin.js')
let child,launchUrl,config,sidePid,log='',facts;const results=[],tasks=[],artifacts=[]
async function wait(check,label,ms=90000){for(let n=0;n<ms/200;n++){const x=await check();if(x)return x;await delay(200)}throw Error('Timeout '+label)}
async function install(tarball){const target=join(root,'packages',hash(await readFile(tarball)).slice(0,16)+'.tgz');await cp(tarball,target);await exec(process.execPath,[host,'plugin','--profile','web','add',target],{env,cwd:root,timeout:120000,maxBuffer:4e6})}
async function start(){
 log='';launchUrl=undefined;sidePid=undefined
 child=spawn(process.execPath,[host,'--profile','web','--patch',join(root,'controlled.patch.yml'),'--host','127.0.0.1','--port','19272','--no-open'],{cwd:root,env:{...env,HUOHUO_PLUGIN_BASE_PYTHON:'/opt/homebrew/bin/python3.13',HUOHUO_PLUGIN_TEST_SIDECAR:join(source,'tests/phase5-sidecar.py'),HUOHUO_PLUGIN_PROOF:join(root,'host-model-proof.jsonl')},stdio:['pipe','pipe','pipe']})
 for(const s of [child.stdout,child.stderr])s.on('data',c=>{log+=c;launchUrl??=log.match(/http:\/\/127\.0\.0\.1:19272\/\?token=[^\s\u001b]+/)?.[0]})
 await wait(()=>launchUrl,'auth URL')
 await writeFile(join(root,'runtime.json'),JSON.stringify({launchUrl,pid:child.pid,root,profile,installed,instance:data}),{mode:0o600})
}
async function ready(){await wait(async()=>{try{const s=await json(join(data,'status.json'));if(s.status==='failed')throw Error('Preparation failed: '+JSON.stringify(s));return s.status==='ready'}catch(e){if(e.code==='ENOENT')return false;throw e}},'ready',240000);config=await json(join(data,'instance.json'));sidePid=(await json(join(data,'status.json'))).pid}
async function descendants(){const {stdout}=await exec('ps',['-axo','pid=,ppid=']);const rows=stdout.trim().split('\n').map(x=>x.trim().split(/\s+/).map(Number)),ids=new Set([child.pid]);for(let n=0;n<10;n++)for(const [pid,ppid]of rows)if(ids.has(ppid))ids.add(pid);return [...ids]}
async function stop(kill=false){
 if(!child||child.exitCode!==null||child.signalCode!==null)return
 const owned=await descendants(),done=new Promise(r=>child.once('exit',r));child.kill(kill?'SIGKILL':'SIGTERM');await done
 await wait(()=>owned.every(pid=>{try{process.kill(pid,0);return false}catch(e){if(e.code==='ESRCH')return true;throw e}}),'owned descendants exit',15000)
 await writeFile(join(root,'last-web.log'),log.replace(/\?token=[^\s\u001b]+/g,'?token=[redacted]'),{mode:0o600});child=undefined
}
async function api(path,body){const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(r.ok,path+': '+r.status);return r.json()}
async function sql(code,args=[]){const {stdout}=await exec(config.python,['-c',code,config.database,...args]);return JSON.parse(stdout)}
async function snapshot(){return sql(`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps({t:c.execute('select count(*) from '+t).fetchone()[0] for t in ['executions','attempts','research_jobs']}))`)}
async function research(label){const body={request_key:'phase8-series-'+label,scope:{entity_id:'SEC:CN:A:600519',exchange:'SSE',operation:'quote_snapshot'},question:'阶段八连续升级合成研究 '+label};const t=await api('/executions',body);assert.equal((await api('/executions',body)).execution_id,t.execution_id);const result=await wait(async()=>{const x=await api('/executions/'+t.execution_id);return !['queued','running'].includes(x.status)&&x},'research');assert.equal(result.status,'succeeded');tasks.push({id:t.execution_id,result:result.result});await delay(1500)}
async function verify(label,level){
 assert.deepEqual(await api('/investment'),facts)
 const counts=await snapshot();assert.deepEqual(counts,{executions:tasks.length,attempts:tasks.length,research_jobs:0})
 for(const t of tasks){const current=await api('/executions/'+t.id);assert.equal(current.status,'succeeded');assert.deepEqual(current.result,t.result)}
 const integrity=await sql(`import sqlite3,json,sys\nc=sqlite3.connect(sys.argv[1]);print(json.dumps({'quick':c.execute('pragma quick_check').fetchall(),'foreign':c.execute('pragma foreign_key_check').fetchall(),'steps':c.execute('select step from phase8_upgrade order by step').fetchall(),'migrations':c.execute("select version from schema_migrations where version like '91%_phase8_%' order by version").fetchall()}))`)
 assert.deepEqual(integrity.quick,[['ok']]);assert.deepEqual(integrity.foreign,[]);assert.deepEqual(integrity.steps,Array.from({length:level},(_,i)=>[801+i]));assert.equal(integrity.migrations.length,level)
 const active=await json(join(data,'active-release.json'));assert.equal(active.release.version,'0.1.0-preview.'+(800+level))
 const component=await json(join(installed,'component-release.json'));assert.equal(active.release.id,component.id)
 for(const [path,digest]of Object.entries(component.files))assert.equal(hash(await readFile(join(installed,path))),digest,'installed file '+path)
 await delay(1200);assert.deepEqual(await snapshot(),counts)
 const storage={};for(const dir of ['components','environments']){try{storage[dir]=(await readdir(join(data,dir))).length}catch(e){if(e.code!=='ENOENT')throw e}}
 results.push({label,status:'passed',version:active.release.version,counts,steps:integrity.steps,componentId:component.id,storage,noReplay:true});await save('running');console.log('PASS '+label)
}
async function save(status){await writeFile(join(out,'upgrade-series.json'),JSON.stringify({status,baseSha256:base.sha256,fixtureOnly:true,artifacts:artifacts.map(({tarball,...item})=>item),results,realModel:false,remote:false},null,2))}
async function makePackages(){
 const stage=join(root,'staging');await mkdir(stage);await exec('tar',['-xzf',base.tarball,'-C',stage]);const pkg=join(stage,'package');let code=await readFile(join(pkg,'host.js'),'utf8')
 const marker='await activateComponents(this.root, release, prepared.environment);';assert.ok(code.includes(marker));code=code.replace(marker,"await __phase8Fault(this.root); "+marker)
 code+="\nasync function __phase8Fault(root){const fs=await import('node:fs/promises');try{if(JSON.parse(await fs.readFile(root+'/fault.json','utf8')).point!=='before-activate')return}catch{return}await fs.writeFile(root+'/fault-reached.json',JSON.stringify({pid:process.pid}),{mode:384});await new Promise(()=>{});}\n";await writeFile(join(pkg,'host.js'),code)
 for(let i=1;i<=3;i++){
  const version='0.1.0-preview.'+(800+i),manifest=await json(join(pkg,'package.json'));manifest.version=version;await writeFile(join(pkg,'package.json'),JSON.stringify(manifest))
  await writeFile(join(pkg,`sidecar/huohuo/research_partner/migrations/${909+i}_phase8_${i}.sql`),(i===1?'CREATE TABLE phase8_upgrade(step INTEGER PRIMARY KEY); ':'')+`INSERT INTO phase8_upgrade VALUES(${800+i});\n`)
  const files={},migrations={};async function inventory(dir,prefix=''){for(const e of await readdir(dir,{withFileTypes:true})){const p=prefix+e.name;if(e.isDirectory())await inventory(join(dir,e.name),p+'/');else if(p!=='component-release.json'){files[p]=hash(await readFile(join(dir,e.name)));if(/^sidecar\/huohuo\/research_partner\/migrations\/.*\.sql$/.test(p))migrations[e.name]=files[p]}}}await inventory(pkg)
  const content={version,files,migrations};await writeFile(join(pkg,'component-release.json'),JSON.stringify({format:1,...content,id:hash(content)}))
  const tarball=join(root,'packages','fixture-'+(800+i)+'.tgz');await exec('tar',['-czf',tarball,'-C',stage,'package'],{env:{...process.env,COPYFILE_DISABLE:'1'}});artifacts.push({version,sha256:hash(await readFile(tarball)),tarball})
 }
}
try{
 await mkdir(real,{mode:0o700});await symlink(real,root);await mkdir(out,{recursive:true});for(const d of ['home','packages'])await mkdir(join(root,d),{mode:0o700});for(const d of ['host','tools'])await symlink(join(source,'artifacts/huohuo-plugin-phase5-private',d),join(root,d))
 await writeFile(join(root,'controlled.patch.yml'),`- id: ui-settings-models\n  config:\n    credentialOnboarding: false\n- id: llm-deepseek\n  disabled: true\n- id: llm-deepseek-account\n  disabled: true\n- id: llm-pi-ai\n  disabled: true\n- id: agent-default-model\n  config:\n    provider: single-plugin-fixture\n    model: A\n    reasoningEffort: deep\n- insert:\n    - id: phase8-model\n      name: ${JSON.stringify(join(source,'lib/tests/phase4-model.js'))}\n`,{mode:0o600})
 await install(base.tarball);await mkdir(join(data,'cache'),{recursive:true});await cp(join(source,'artifacts/huohuo-plugin-phase5-stability-private/dsh/profiles/web/huohuo-data/cache/pip'),join(data,'cache/pip'),{recursive:true});await start();await ready()
 const preview=await api('/investment/preview',{command:'holding',payload:{ticker:'600519',name:'阶段八合成持仓',quantity:100,cost_price:12,effective_at:new Date().toISOString(),reason:'连续升级数据保留验收'}});await api('/investment/commit',{preview_id:preview.preview_id,request_key:preview.preview_id});facts=await api('/investment');await research('base');await stop();await makePackages()
 for(let level=1;level<=3;level++){
  await install(artifacts[level-1].tarball)
  if(level===2){
   await writeFile(join(data,'fault.json'),JSON.stringify({point:'before-activate'}),{mode:0o600});await start();await wait(async()=>{try{return await json(join(data,'fault-reached.json'))}catch{return false}},'activation fault',240000)
   const previous=await json(join(data,'active-release.json'));assert.equal(previous.release.version,artifacts[0].version);await stop(true)
   const after=await snapshot();assert.equal(after.executions,tasks.length);assert.equal(after.attempts,tasks.length)
   await rm(join(data,'fault.json'));await rm(join(data,'fault-reached.json'));results.push({label:'second-upgrade-interrupted-before-activation',status:'passed',previousActivePreserved:true,allOwnedProcessesExited:true})
  }
  await start();await ready();await verify('upgrade-'+level,level);await research('after-'+level);await verify('new-research-'+level,level);await stop()
 }
 await install(artifacts[2].tarball);await start();await ready();await verify('same-version-reinstall',3);await stop()
 await install(artifacts[1].tarball);await start();const failed=await wait(async()=>{try{const s=await json(join(data,'status.json'));return s.status==='failed'&&s}catch{return false}},'downgrade rejected');assert.equal(failed.retryable,true);assert.deepEqual(await snapshot(),{executions:tasks.length,attempts:tasks.length,research_jobs:0})
 results.push({label:'incompatible-downgrade',status:'passed',dataPreserved:true,diagnostic:failed.message??failed.error??failed.stage});await save('running')
 // Pause here for actual browser failure inspection; the driver releases this private marker.
 await writeFile(join(root,'browser-checkpoint.json'),JSON.stringify({stage:'downgrade-failed'}),{mode:0o600});await wait(async()=>{try{await stat(join(root,'continue-after-browser'));return true}catch{return false}},'browser failure check',600000);await stop()
 await install(artifacts[2].tarball);await start();await ready();await verify('recover-latest',3)
 const backups=await sql(`import sqlite3,json,sys,pathlib\nrows=[]\nfor p in pathlib.Path(sys.argv[1]).parent.glob('business.sqlite3.before-*'):\n if '.prepare-' in p.name:continue\n with sqlite3.connect(p) as c:\n  exists=c.execute("select name from sqlite_master where name='phase8_upgrade'").fetchone()\n  rows.append({'quick':c.execute('pragma quick_check').fetchone()[0],'steps':c.execute('select step from phase8_upgrade order by step').fetchall() if exists else [],'executions':c.execute('select count(*) from executions').fetchone()[0]})\nprint(json.dumps(rows))`)
 for(const b of backups)assert.equal(b.quick,'ok');for(let n=0;n<3;n++)assert.ok(backups.some(b=>b.steps.length===n),'backup of schema '+n)
 results.push({label:'per-generation-backups',status:'passed',backups});await save('passed');await writeFile(join(root,'browser-checkpoint.json'),JSON.stringify({stage:'recovered-ready'}),{mode:0o600});console.log('PASS series; latest ready for browser and stop')
 await new Promise(r=>child.once('exit',r))
}catch(e){await writeFile(join(root,'series-error.txt'),String(e.stack),{mode:0o600}).catch(()=>{});await save('failed').catch(()=>{});await stop().catch(()=>{});throw e}
