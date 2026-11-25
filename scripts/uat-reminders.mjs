// 先启动 smoke-skills --serve --business --activity；仅本次合成实例、原生 DSH、零外发。
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {notificationLoop} from '../lib/distribution/notification-worker.js'
const out=resolve(process.env.HUOHUO_SMOKE_OUT||'artifacts/reminder-uat')
const runtime=JSON.parse(await readFile(join(out,'runtime.json'),'utf8'))
assert.equal(runtime.model,'controlled');assert.equal(runtime.provider,'synthetic')
assert.ok(runtime.instance.startsWith(out+'/instances/'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'))
assert.equal(config.host,'127.0.0.1')
const {chromium}=await import(process.env.HUOHUO_PLAYWRIGHT||'playwright')
const browser=await chromium.launch({headless:true,channel:'chrome'})
const controller=new AbortController(),delivery=notificationLoop(config,controller.signal)
const report={status:'not-tested',environment:'真实 DSH + SQLite；合成来源；仅应用内；无真实模型或外发',checks:[],screenshots:[]}
const errors=[]
let activePage
const pass=name=>{report.checks.push({name,status:'passed'});console.log('passed: '+name)}
async function api(path,body,worker=false){
 const response=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body===undefined?'GET':'POST',headers:{Authorization:`Bearer ${worker?config.worker_token:config.user_token}`,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)})
 const result=await response.json();assert.ok(response.ok,`${path}: ${JSON.stringify(result)}`);return result
}
async function eventually(read,predicate,label){
 for(let i=0;i<80;i++){const value=await read();if(predicate(value))return value;await new Promise(r=>setTimeout(r,250))}
 throw Error(label)
}
async function enter(page,hash=''){
 activePage=page
 page.setDefaultTimeout(20000)
 page.on('pageerror',e=>errors.push(e.message))
 const url=new URL(runtime.launchUrl);url.hash=hash
 await page.goto(url.href)
 await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000})
 await page.locator('#huohuo-boot').waitFor({state:'detached',timeout:20000})
 const next=page.getByRole('button',{name:'继续',exact:true})
 if(await next.isVisible())await next.click()
}
async function fold(page){
 for(let i=0;i<12;i++){
  const close=page.getByRole('button',{name:'收起这条提醒，事项仍保留',exact:true})
  if(!await close.isVisible())return
  await close.click();await page.waitForTimeout(120)
 }
}
const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
const page=await context.newPage()
try{
 const pending=(await api('/notifications/attention')).items
 assert.ok(pending.length>=2)
 await enter(page)
 await page.locator('[data-huohuo-reminder]').waitFor({timeout:30000})
 assert.ok((await page.locator('[data-huohuo-reminder]').innerText()).includes('去处理'))
 pass('新浏览器首次打开即恢复服务端未处理提醒')
 await fold(page)
 assert.equal((await api('/notifications/attention')).items.length,pending.length)
 await page.getByRole('button',{name:/^动态/}).click()
 const section=page.getByRole('region',{name:'需要你处理'})
 await section.waitFor()
 assert.ok((await section.innerText()).includes('去处理'))
 const failed=pending.find(r=>r.execution_id)
 assert.ok(failed)
 const target=new URL(runtime.launchUrl);target.hash=new URLSearchParams({'huohuo-view':'mandates',mandate:failed.mandate_id,execution:failed.execution_id,attention:failed.id}).toString()
 await page.goto(target.href)
 await page.locator(`[id="execution-${failed.execution_id}"]`).waitFor({timeout:30000})
 assert.equal(await page.evaluate(()=>JSON.parse(sessionStorage.getItem('huohuo-return')).execution),failed.execution_id)
 await page.waitForFunction(id=>document.activeElement?.id===`execution-${id}`,failed.execution_id)
 pass('外部形式链接打开原委托并展开、定位本次失败执行')
 await eventually(()=>api('/notifications/attention'),r=>r.items.some(x=>x.id===failed.id&&x.seen_at),'打开直达链接后未记录查看状态')
 assert.equal((await api('/notifications/attention')).items.length,pending.length)
 await page.reload()
 await page.locator(`[id="execution-${failed.execution_id}"]`).waitFor({timeout:30000})
 assert.equal(await page.locator('[data-huohuo-reminder]').isVisible(), false)
 await page.getByRole('button',{name:/^关闭.*委托详情$/}).click()
 await page.locator('[data-huohuo-reminder]').waitFor({timeout:30000});await fold(page)
 pass('查看详情和刷新不遮挡研究正文，关闭后待处理提醒仍保留')
 // 新上下文无 localStorage，以服务端状态恢复；认证入口片段通过 DSH 去 token 跳转保留。
 const other=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
 const second=await other.newPage();await enter(second)
 await second.locator('[data-huohuo-reminder]').waitFor({timeout:30000});await fold(second)
 pass('另一浏览器上下文恢复同一待处理事项')
 await second.getByRole('button',{name:/^动态/}).click()
 for(const colorScheme of ['light','dark'])for(const width of [1440,1024,390]){
  await second.emulateMedia({colorScheme});await second.setViewportSize({width,height:900})
  assert.ok(await second.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  const file=`attention-${width}-${colorScheme}.png`
  await second.screenshot({path:join(out,file),fullPage:true});report.screenshots.push(file)
 }
 pass('1440/1024/390 双主题待处理列表无页面横向溢出')
 await second.setViewportSize({width:1440,height:900})
 const region=second.getByRole('region',{name:'需要你处理'})
 const first=region.locator('article').first()
 await first.getByRole('button',{name:'1 小时后提醒',exact:true}).click()
 await eventually(()=>api('/notifications/attention'),r=>r.items.some(x=>x.snooze_until>Date.now()/1000),'稍后提醒未保存')
 pass('稍后提醒保存到服务端，事项仍保留')
 await first.getByRole('button',{name:'忽略此项',exact:true}).click()
 await first.getByRole('button',{name:'确认忽略',exact:true}).click()
 await eventually(()=>api('/notifications/attention'),r=>r.items.length===pending.length-1,'忽略未生效')
 pass('明确忽略结束同一事项，轮询不重新创建')
 // 通过原委托生命周期操作解决另一个异常，而非把“查看”当处理。
 const remaining=(await api('/notifications/attention')).items.find(r=>r.mandate_id)
 const mandate=await api('/mandates/'+remaining.mandate_id)
 await api('/mandates/'+remaining.mandate_id+'/pause',{request_key:'uat-pause-attention',expected_revision:mandate.mandate.current_revision,expected_generation:mandate.generation})
 await eventually(()=>api('/notifications/attention'),r=>!r.items.some(x=>x.id===remaining.id),'原委托暂停后事项未结束')
 pass('原委托暂停后待处理状态同步结束')
 const notice=(await api('/notifications')).items.find(r=>r.channel==='app')
 assert.ok(notice)
 const precise=new URL(runtime.launchUrl);precise.hash=new URLSearchParams({'huohuo-view':'mandates',mandate:notice.mandate_id,decision:notice.decision_id}).toString()
 await second.goto(precise.href)
 await second.locator(`[id="${notice.decision_id}"]`).waitFor({timeout:30000})
 assert.equal(await second.evaluate(()=>JSON.parse(sessionStorage.getItem('huohuo-return')).decision),notice.decision_id)
 pass('具体研究提醒链接定位到同一决定及其依据')
 await other.close()
 // 原生 DSH 问答：验证 Host 捕获及用户回答后的自动结束。
 await fold(page)
 const detailClose=page.getByRole('button',{name:/^关闭.*委托详情$/})
 if(await detailClose.count())await detailClose.click()
 await page.getByRole('button',{name:'对话',exact:true}).click()
 await page.getByRole('button',{name:'新对话',exact:true}).click()
 const editor=page.locator('[contenteditable="true"]').first()
 await editor.fill('回放 B17：合成问答提醒闭环验收，不创建委托、不外发。');await editor.press('Enter')
 const question=page.locator('[data-question-key] > section')
 await question.waitFor({timeout:30000})
 const interaction=await eventually(()=>api('/notifications/attention'),r=>r.items.some(x=>x.session_id),'原生 DSH 待交互未进入后台提醒')
 const native=interaction.items.find(x=>x.session_id)
 pass('真实 DSH 原生问题经 Host 接入服务端待处理状态')
 const nativeContext=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'})
 const nativePage=await nativeContext.newPage()
 await enter(nativePage,new URLSearchParams({'huohuo-view':'chat',session:native.session_id,attention:native.id}).toString())
 const nativeQuestion=nativePage.locator('[data-question-key] > section')
 await nativeQuestion.waitFor({timeout:30000});await fold(nativePage)
 pass('原生待确认链接在新浏览器上下文直接打开原对话，不被新对话初始化覆盖')
 await nativeQuestion.getByRole('radio',{name:'取消',exact:true}).click()
 await nativeQuestion.getByRole('button',{name:/提交/}).click()
 await eventually(()=>api('/notifications/attention'),r=>!r.items.some(x=>x.id===native.id),'原生问题回答后事项未结束')
 pass('在原生问答回答后，服务端待处理事项自动结束')
 await nativeContext.close()
 assert.deepEqual(errors,[])
 report.status='passed'
}catch(error){report.status='failed';report.error=String(error).replace(/([?&]token=)[^&#\s]+/g,'$1[redacted]');report.pageErrors=errors;await (activePage||page).screenshot({path:join(out,'failure.png'),fullPage:true});throw Error(report.error)}
finally{controller.abort();await delivery;await browser.close();await writeFile(join(out,'uat-report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,checks:report.checks,error:report.error}))}
