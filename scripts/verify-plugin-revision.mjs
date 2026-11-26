// Reproduce the discovered historical-cost bug in the installed, isolated candidate.
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.ok(root&&(resolve(root).startsWith('/private/tmp/huohuo-plugin-phase5')||resolve(root)===resolve('artifacts/huohuo-plugin-phase5-private')))
const r=JSON.parse(await readFile(join(root,'runtime.json'))),c=JSON.parse(await readFile(join(r.instance,'instance.json')))
async function api(path,body){const response=await fetch(`http://127.0.0.1:${c.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${c.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await response.json();assert.ok(response.ok,JSON.stringify(data));return data}
async function change(command,payload){const p=await api('/investment/preview',{command,payload});return api('/investment/commit',{preview_id:p.preview_id,request_key:randomUUID()})}
if(process.argv.includes('--verify')){
 const saved=JSON.parse(await readFile(join(root,'revision-guard-snapshot.json')))
 assert.deepEqual(await api('/investment'),saved)
 const proof=(await readFile(join(root,'host-model-proof.jsonl'),'utf8')).trim().split('\n').map(JSON.parse).filter(x=>x.scenario==='重算保护')
 assert.ok(proof.some(x=>x.results.some(v=>v.ok===false&&v.detail.includes('历史持仓快照成本未知'))))
 await writeFile('artifacts/single-plugin-phase5/revision-guard-report.json',JSON.stringify({status:'passed',candidate:'0.1.0-preview.5',native_confirmation:false,native_preview_rejected:true,facts_unchanged:true,quantity:saved.holdings[0].quantity,reason:'historical unknown cost is not an empty position'},null,2)+'\n')
 console.log('PASS: actual native-chat preview rejected; persisted holdings and facts unchanged')
}else{
 const now=Date.now(),at=offset=>new Date(now-offset).toISOString(),request_id='phase5-guard-'+randomUUID()
 await change('holding',{ticker:'600519',name:'贵州茅台',quantity:1200,cost_price:null,effective_at:at(1000),reason:'合成较晚未知成本快照'})
 await change('holding',{ticker:'600519',name:'贵州茅台',quantity:1000,cost_price:12,effective_at:at(60000),reason:'合成较早已知成本快照'})
 await change('trade',{request_id,ticker:'600519',side:'buy',quantity:100,price:12,fees:0,traded_at:at(50000),affects_holdings:true})
 const plan=JSON.parse(await readFile(join(root,'chat-plans.json')))
 plan['重算保护']=[{name:'preview_investment_change',args:{command:'revision',payload:{trade_request_id:request_id,operation:'void',reason:'合成危险重算拒绝验收',affects_holdings:true}}}]
 await writeFile(join(root,'chat-plans.json'),JSON.stringify(plan,null,2),{mode:0o600})
 await writeFile(join(root,'revision-guard-snapshot.json'),JSON.stringify(await api('/investment')),{mode:0o600})
 console.log('Synthetic historical-cost case prepared; send 阶段五 重算保护 in native chat')
}
