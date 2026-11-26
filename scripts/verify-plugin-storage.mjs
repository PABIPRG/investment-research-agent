// Isolated consumer only. Synthetic pressure never touches user data or existing credentials.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir,readdir,lstat,utimes,access} from 'node:fs/promises'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.match(root??'',/^\/private\/tmp\/huohuo-plugin-phase5-storage[0-9a-z-]*$/)
const data=join(root,'dsh/profiles/web/huohuo-data'),action=process.argv[2]
const json=async p=>JSON.parse(await readFile(p,'utf8'))
const config=await json(join(data,'instance.json'))
async function api(path,body){const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+config.user_token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(r.ok,`${path}: ${r.status}`);return r.json()}
async function filesHash(){const files={};async function walk(path,rel){for(const e of await readdir(path,{withFileTypes:true})){if(e.isSymbolicLink())continue;const p=join(path,e.name),r=join(rel,e.name);if(e.isDirectory())await walk(p,r);else if(e.isFile())files[r]=createHash('sha256').update(await readFile(p)).digest('hex')}}for(const dir of ['runs','strategy-runs','workspace','sdk']){try{await walk(join(data,dir),dir)}catch(e){if(e.code!=='ENOENT')throw e}}return files}
async function businessHash(){const {stdout}=await promisify(execFile)(config.python,['-c',`import sqlite3,json,hashlib,sys\nc=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)\nprint(json.dumps({t:{'rows':len(rows),'sha256':hashlib.sha256(json.dumps(rows,sort_keys=True).encode()).hexdigest()} for t in ['executions','attempts','evidence','events','commands'] for rows in [c.execute('select * from '+t+' order by rowid').fetchall()]}))`,config.database]);return JSON.parse(stdout)}
const key=n=>n.toString(16).padStart(64,'0')
if(action==='business'){
 const before=await businessHash()
 for(let n=0;n<12;n++){
  const body={request_key:'storage-'+n,scope:{entity_id:'SEC:CN:A:000001',exchange:'SZSE',operation:'quote_snapshot'},question:n%4===3?'PHASE3_RATE_LIMIT 受控限流':'STORAGE_CONTROLLED 受控研究与证据'}
  const created=await api('/executions',body)
  for(let i=0;i<150;i++){const task=await api('/executions/'+created.execution_id);if(!['queued','running'].includes(task.status)){assert.equal(task.status,n%4===3?'failed':'succeeded');break}await delay(100);if(i===149)throw Error('research timeout')}
  assert.equal((await api('/executions',body)).execution_id,created.execution_id)
 }
 await writeFile(join(root,'business-growth.json'),JSON.stringify({before,after:await businessHash()}),{mode:0o600});console.log('PASS 12 controlled tasks (9 successes with evidence, 3 failures)')
}else if(action==='seed'){
 await assert.rejects(access(join(data,'runtime-owner.lock')),{code:'ENOENT'})
 const active=await json(join(data,'active-release.json'))
 for(const [n,old] of [[101,true],[102,true],[103,false],[104,true]]){
  const p=join(data,'environments',key(n));await mkdir(join(p,'lib'),{recursive:true});await writeFile(join(p,'pyvenv.cfg'),'synthetic environment fixture')
  await writeFile(join(p,'lib','payload'),Buffer.alloc(8*1024*1024,65));await writeFile(join(p,'complete.json'),JSON.stringify({key:key(n),identity:'synthetic-fixture',requirements:key(999)}))
  if(old)await utimes(join(p,'complete.json'),new Date(0),new Date(0))
 }
 // Previous is an explicit protection fixture, not a claim that this fake venv is executable.
 await writeFile(join(data,'previous-release.json'),JSON.stringify({...active,environment:key(102)}))
 await writeFile(join(data,'environments',key(104),'unknown-business.sqlite3'),'PROTECTED_UNKNOWN')
 await writeFile(join(data,'storage-pressure.json'),'{}')
 await writeFile(join(root,'retention-before.json'),JSON.stringify({business:await businessHash(),files:await filesHash(),active:active.environment}),{mode:0o600})
 console.log('Seeded 32 MiB synthetic environment pressure; business and research hashes saved')
}else if(action==='verify'){
 const before=await json(join(root,'retention-before.json'))
 assert.deepEqual(await businessHash(),before.business)
 const files=await filesHash();for(const [name,hash] of Object.entries(before.files))assert.equal(files[name],hash,name)
 await assert.rejects(access(join(data,'environments',key(101))),{code:'ENOENT'})
 for(const name of [before.active,key(102),key(103),key(104)])await access(join(data,'environments',name))
 const logs=[];for(const n of await readdir(data))if(/^sidecar\.log(?:\.[1-3])?$/.test(n)){const stat=await lstat(join(data,n));assert.ok(stat.size<=2*1024*1024);logs.push({name:n,bytes:stat.size})}
 assert.ok(logs.length>=2&&logs.length<=4)
 const report={status:'passed',injectedLogBytes:12*1024*1024,retainedLogBytes:logs.reduce((s,x)=>s+x.bytes,0),logs,removedEnvironmentPayloadBytes:8*1024*1024,protectedFiles:Object.keys(before.files).length,business:before.business,maintenance:await json(join(data,'storage-maintenance.json')),realModel:false}
 await writeFile(join(root,'retention-evidence.json'),JSON.stringify(report,null,2),{mode:0o600});console.log(JSON.stringify({...report,business:Object.fromEntries(Object.entries(before.business).map(([k,v])=>[k,v.rows]))}))
}else if(action==='post'){
 const measure=async()=>JSON.parse((await promisify(execFile)(process.execPath,['scripts/measure-plugin-storage.mjs',data])).stdout)
 const before=await measure(),prior=await businessHash()
 assert.equal(prior.executions.rows,12)
 const body={request_key:'storage-post-maintenance',scope:{entity_id:'SEC:CN:A:000001',exchange:'SZSE',operation:'quote_snapshot'},question:'STORAGE_POST_MAINTENANCE 清理后受控研究'}
 const created=await api('/executions',body)
 for(let i=0;i<150;i++){const task=await api('/executions/'+created.execution_id);if(task.status==='succeeded')break;assert.ok(['queued','running'].includes(task.status));await delay(100);if(i===149)throw Error('post-maintenance timeout')}
 assert.equal((await api('/executions',body)).execution_id,created.execution_id)
 const state=await businessHash();assert.equal(state.executions.rows,13);assert.equal(state.attempts.rows,13);assert.equal(state.evidence.rows,10)
 const {stdout}=await promisify(execFile)(config.python,['-c',"import sqlite3,sys; c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True); print(c.execute('pragma integrity_check').fetchone()[0])",config.database]);assert.equal(stdout.trim(),'ok')
 await writeFile(join(root,'post-maintenance.json'),JSON.stringify({status:'passed',before,after:await measure(),business:state,integrity:'ok',realModel:false},null,2),{mode:0o600})
 console.log('PASS post-maintenance research, idempotence and SQLite integrity; totals 13 tasks / 13 attempts / 10 evidence')
}else throw Error('Expected business, seed, verify or post')
