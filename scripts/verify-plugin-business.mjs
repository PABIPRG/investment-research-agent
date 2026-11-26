// Same final plugin installed into a fresh phase-five consumer; no real sources.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.ok(root&&(resolve(root).startsWith('/private/tmp/huohuo-plugin-phase5')||resolve(root)===resolve('artifacts/huohuo-plugin-phase5-private')))
const runtime=JSON.parse(await readFile(join(root,'runtime.json')))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json')))
const login=await fetch(runtime.launchUrl,{redirect:'manual'})
const cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ')
assert.ok(cookie)
async function web(path,body,scope=config.principal){return fetch(new URL('/api/huohuo/'+path,runtime.launchUrl),{method:body?'POST':'GET',headers:{Cookie:cookie,'Content-Type':'application/json','X-Huohuo-Instance':scope},body:body?JSON.stringify(body):undefined})}
async function api(path,body){const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.ok(r.ok,`${path}: ${r.status}`);return r.json()}
const report={status:'passed',model:'controlled',source:'synthetic',checks:[]}
const pass=name=>report.checks.push(name)
const before=await api('/investment')
assert.equal((await web('investment')).status,200);pass('authenticated current-instance read succeeds')
const unauth=await fetch(new URL('/api/huohuo/investment',runtime.launchUrl))
assert.equal(unauth.status,401);pass('DSH unauthenticated business read denied')
for(const [path,body] of [['transfer',{operation:'uploads',session_id:'forged'}],['data-source-command',{operation:'prepare',action:'delete',session_id:'forged'}]]){
 assert.equal((await web(path,body)).status,400);pass(path+' rejects browser session injection')
}
const wrong=await web('investment',undefined,'other-instance');assert.ok(wrong.status>=400);pass('cross-instance browser fence denied')
assert.deepEqual(await api('/investment'),before)
const strategy=await api('/strategies')
// as_of is calculated at read time, not durable business state.
delete strategy.attribution?.as_of;delete strategy.pool?.as_of
const snapshots={investment:before,strategies:strategy,mandates:await api('/mandates'),industry:await api('/industry-chain')}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
if(process.argv.includes('--restart')){
 const saved=JSON.parse(await readFile(join(root,'business-snapshot.json')))
 for(const name of ['investment','strategies'])assert.equal(hash(snapshots[name]),saved.hashes[name],name+' changed on restart')
 assert.deepEqual(snapshots.mandates.items.map(x=>[x.mandate.mandate_id,x.mandate.status]),saved.mandates)
 pass('investment, strategy and mandate identity/state persisted after DSH restart')
}else{
 await writeFile(join(root,'business-snapshot.json'),JSON.stringify({hashes:Object.fromEntries(Object.entries(snapshots).map(([k,v])=>[k,hash(v)])),mandates:snapshots.mandates.items.map(x=>[x.mandate.mandate_id,x.mandate.status])}),{mode:0o600})
 pass('snapshot captured after native UI actions')
}
const out=resolve('artifacts/single-plugin-phase5');await mkdir(out,{recursive:true})
await writeFile(join(out,process.argv.includes('--restart')?'restart-report.json':'business-report.json'),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify(report))
