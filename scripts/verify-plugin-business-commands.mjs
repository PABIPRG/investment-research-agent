// Installed Tool -> actual sidecar/SQLite contract acceptance. NOT native browser UAT.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {randomUUID,createHash} from 'node:crypto'
const root=process.env.HUOHUO_SPIKE_ROOT
assert.ok(root&&(resolve(root).startsWith('/private/tmp/huohuo-plugin-phase5')||resolve(root)===resolve('artifacts/huohuo-plugin-phase5-private')))
const runtime=JSON.parse(await readFile(join(root,'runtime.json'))),config=JSON.parse(await readFile(join(runtime.instance,'instance.json')))
const address=`http://127.0.0.1:${config.port}`,session='phase5-contract-'+randomUUID()
const exec=()=>({agent:{session:{id:session}},callId:randomUUID(),signal:new AbortController().signal})
const module=path=>import(pathToFileURL(join(runtime.installed,'lib/product/chat',path)).href)
async function raw(path,body){return fetch(address+path,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined})}
async function api(path,body){const r=await raw(path,body);const v=await r.json();assert.ok(r.ok,`${path} ${r.status}: ${JSON.stringify(v)}`);return v}
const holdingAt=new Date(Date.now()-2000).toISOString(),tradeAt=new Date(Date.now()-1000).toISOString()
const report={status:'passed',native_browser:false,confirmation:'test callback, not a real native answer',checks:[]}
const pass=name=>{report.checks.push(name);console.log('PASS:',name)}
const yes=async()=>({answers:[{id:'business-confirm',selected:['确认执行']}]})
const {createInvestmentTools}=await module('investment-tools.js')
const tools=createInvestmentTools(address,config.user_token,yes),find=name=>tools.find(t=>t.name===name)
async function change(command,payload){const p=await find('preview_investment_change').execute({command,payload},exec());assert.equal(p.ok,true,JSON.stringify(p));const context=exec();const result=await find('commit_investment_change').execute({preview_id:p.data.preview_id},context);assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.data.saved,true);return {p,context,result}}
await change('holding',{ticker:'600519',name:'贵州茅台',quantity:1000,cost_price:null,effective_at:holdingAt,reason:'合成接口验收'})
let facts=await api('/investment');assert.equal(facts.holdings[0].cost_price,null)
const before=JSON.stringify(facts)
const cancelled=createInvestmentTools(address,config.user_token,async()=>({answers:[]})).find(t=>t.name==='commit_investment_change')
const preview=await find('preview_investment_change').execute({command:'holding',payload:{ticker:'600519',name:'贵州茅台',quantity:9999,cost_price:12,effective_at:holdingAt,reason:'合成取消验收'}},exec())
assert.equal(preview.ok,true,JSON.stringify(preview))
assert.equal((await cancelled.execute({preview_id:preview.data.preview_id},exec())).saved,false)
assert.equal(JSON.stringify(await api('/investment')),before);pass('holding unknown cost preserved; cancelled confirmation writes nothing')
const watched=await change('watchlist',{ticker:'600519',name:'贵州茅台',remove:false,reason:'合成自选 '+session})
const again=await find('commit_investment_change').execute({preview_id:watched.p.data.preview_id},watched.context);assert.equal(again.reconciled,true)
const conflict=await find('commit_investment_change').execute({preview_id:preview.data.preview_id},exec());assert.equal(conflict.ok,false);pass('watchlist receipt reconciles; stale preview rejected')
await change('holding',{ticker:'600519',name:'贵州茅台',quantity:1000,cost_price:12,effective_at:holdingAt,reason:'合成成本校正后验证同步成交'})
await change('trade',{ticker:'600519',name:'贵州茅台',side:'buy',quantity:100,price:12,fees:1,traded_at:tradeAt,affects_holdings:true})
facts=await api('/investment');assert.equal(facts.holdings[0].quantity,1100)
const trade=facts.trades.find(t=>t.quantity===100 && !t.voided)
await change('revision',{trade_request_id:trade.request_id,operation:'void',reason:'合成撤销',affects_holdings:true})
facts=await api('/investment');assert.equal(facts.holdings[0].quantity,1000);pass('trade and revision use same persisted investment facts')
const {createIndustryChainTools}=await module('industry-chain-tools.js')
const chain=createIndustryChainTools(address,config.user_token,yes)[0]
const installed=await chain.execute({action:'bootstrap'},exec());assert.equal(installed.status,'committed',JSON.stringify(installed))
const queried=await api('/industry-chain/query',{path:'/companies/600001',params:{}});assert.equal(queried.data.name,'核心甲')
await writeFile(join(runtime.instance,'test-control.json'),JSON.stringify({chain_fail:true}),{mode:0o600})
const failed=await chain.execute({action:'refresh'},exec());assert.ok(['unconfirmed','failed'].includes(failed.status)||failed.ok===false,JSON.stringify(failed))
assert.equal((await api('/industry-chain/query',{path:'/companies/600001',params:{}})).data.name,'核心甲')
await writeFile(join(runtime.instance,'test-control.json'),'{}',{mode:0o600});pass('industry seed/query; failed refresh preserves previous valid snapshot')
const upload=await api('/transfer/upload',{session_id:session,request_key:randomUUID(),filename:'合成旧数据.json',content:await readFile(join(root,'合成旧数据.json'),'utf8')})
const {createTransferTools}=await module('transfer-tools.js')
const importer=createTransferTools(address,config.user_token,async()=>({answers:[{id:'transfer-confirm',selected:['确认导入']}]})).find(t=>t.name==='import_legacy_data')
const context=exec(),imported=await importer.execute({upload_id:upload.upload_id,selected:['holdings','watchlist','strategies','research','mandates']},context)
assert.equal(imported.status,'committed',JSON.stringify(imported))
assert.equal((await importer.execute({upload_id:upload.upload_id,selected:['holdings','watchlist','strategies','research','mandates']},context)).status,'committed')
assert.equal((await api('/investment')).holdings.find(x=>x.ticker==='600519').quantity,1000)
const mandates=await api('/mandates');assert.ok(mandates.items.length);assert.ok(mandates.items.some(x=>x.mandate.status==='paused'));assert.ok(mandates.items.every(x=>['paused','ended'].includes(x.mandate.status)))
assert.equal((await api('/transfer/status',{session_id:session,preview_id:imported.batch_id})).status,'committed')
assert.equal((await raw('/transfer/status',{session_id:'other-session',preview_id:imported.batch_id})).status,404)
const archive=await api('/transfer/archive',{session_id:session});assert.ok(archive.total>0)
for(const item of archive.items){const d=await api('/transfer/archive',{session_id:session,archive_id:item.id});assert.ok(!JSON.stringify(d).includes('synthetic-only-not-a-credential'))}
pass('legacy import keeps current holdings, pauses mandates, strips secrets; cross-session receipt denied')
const evidence=await api('/research-tools/run',{session_id:session,call_id:randomUUID(),tool_id:'market_overview_lookup',arguments:{}});assert.equal(evidence.status,'ok')
const {createDeliverableTools}=await module('deliverable-tools.js')
const deliveries=createDeliverableTools(address,config.user_token)
report.files=[]
for(const format of ['json','csv','xlsx']){
 const spec={format,title:'阶段五合成成果',content_kind:'evidence',evidence_ids:[evidence.evidence_id],limitations:'合成接口验收，非真实研究'}
 if(format!=='json')spec.tables=[{name:'合成表',evidence_id:evidence.evidence_id,records_path:['data','records'],columns:[{key:'code',label:'证券代码',type:'text'},{key:'cost',label:'成本',type:'number'},{key:'note',label:'备注',type:'text'}]}]
 let file
 const factory=createDeliverableTools(address,config.user_token,(_exec,value)=>{file=value})
 const result=await factory[0].execute(spec,exec());assert.equal(result.ok,true,JSON.stringify(result))
 const response=await raw('/deliverables/download',{id:file.id,part:'file',session_id:session});assert.equal(response.status,200)
 const bytes=Buffer.from(await response.arrayBuffer());assert.ok(bytes.length>0)
 assert.ok((await raw('/deliverables/download',{id:file.id,part:'file',session_id:'other-session'})).status>=400)
 const location=join(root,'download-'+format);await writeFile(location,bytes,{mode:0o600})
 report.files.push({format,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')})
}
pass('JSON/CSV/XLSX formal evidence files generated; wrong session download denied')
await mkdir('artifacts/single-plugin-phase5',{recursive:true})
await writeFile('artifacts/single-plugin-phase5/commands-report.json',JSON.stringify(report,null,2)+'\n')
console.log('All contract checks passed; native browser interaction remains a separate gate.')
