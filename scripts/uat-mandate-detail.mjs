// 真实 DSH 页面；仅 smoke-skills --serve --business --activity 的独立合成实例。
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
const base=resolve(process.env.HUOHUO_SMOKE_OUT||'artifacts/reminder-uat'),out=resolve('artifacts/mandate-detail-uat')
const runtime=JSON.parse(await readFile(join(base,'runtime.json'),'utf8'))
assert.equal(runtime.model,'controlled');assert.equal(runtime.provider,'synthetic');assert.ok(runtime.instance.startsWith(base+'/instances/'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'))
assert.equal(config.host,'127.0.0.1');await mkdir(out,{recursive:true})
const {chromium}=await import(process.env.HUOHUO_PLAYWRIGHT||'playwright')
const browser=await chromium.launch({channel:'chrome',headless:true})
const context=await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce'}),page=await context.newPage()
const report={status:'not-tested',environment:'真实 DSH/SQLite，独立合成来源，无真实模型或外发',checks:[],screenshots:[]},errors=[]
page.on('pageerror',error=>errors.push(error.message));page.setDefaultTimeout(20000)
const pass=name=>{report.checks.push({name,status:'passed'});console.log('passed: '+name)}
async function api(path){const r=await fetch(`http://127.0.0.1:${config.port}${path}`,{headers:{Authorization:`Bearer ${config.user_token}`}});assert.equal(r.status,200);return r.json()}
async function fold(){for(let i=0;i<20;i++){const close=page.getByRole('button',{name:'收起这条提醒，事项仍保留',exact:true});if(!await close.count())return;await close.click()}}
let entered=false
async function enter(item,execution,decision){if(!entered){await page.goto(runtime.launchUrl);await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000});await page.locator('#huohuo-boot').waitFor({state:'detached'});const intro=page.getByRole('button',{name:'继续',exact:true});if(await intro.isVisible())await intro.click();await fold();entered=true}const url=new URL(runtime.launchUrl);url.hash=new URLSearchParams({'huohuo-view':'mandates',mandate:item.mandate.mandate_id,...(execution?{execution}:{}),...(decision?{decision}:{})}).toString();await page.goto(url.href);await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000});await page.locator('#huohuo-boot').waitFor({state:'detached'});const next=page.getByRole('button',{name:'继续',exact:true});if(await next.isVisible())await next.click();if(!execution&&!decision)await fold();await page.getByRole('dialog',{name:/委托详情/}).waitFor()}
async function eventually(predicate){for(let i=0;i<60;i++){if(await predicate())return;await page.waitForTimeout(200)}throw Error('状态未按预期更新')}
const dialog=page.getByRole('dialog',{name:/委托详情/})
try{
 const items=(await api('/mandates')).items
 const many=items.find(x=>x.executions.length>5),failed=items.find(x=>x.executions[0]?.status==='failed')
 assert.ok(many&&failed)
 await enter(failed)
 await dialog.getByRole('heading',{name:'最近一次未完成',exact:true}).waitFor()
 const original=dialog.locator('details').filter({has:page.locator('summary').filter({hasText:'查看委托原文与版本'})})
 assert.equal(await original.getByText(failed.revision.goal,{exact:true}).isVisible(),false)
 assert.equal(await dialog.locator('[id^="execution-"]').count(),0)
 await dialog.getByText('查看委托原文与版本',{exact:true}).click()
 assert.equal(await original.getByText(failed.revision.goal,{exact:true}).isVisible(),true)
 await dialog.getByText('查看委托原文与版本',{exact:true}).click()
 pass('约定、当前进展、后续安排、历史分区清楚；原始内容可展开且不占首屏')
 for(const colorScheme of ['light','dark'])for(const viewport of [{width:1440,height:900},{width:1024,height:768},{width:390,height:844},{width:390,height:500}]){
  await page.emulateMedia({colorScheme});await page.setViewportSize(viewport)
  const metrics=await dialog.evaluate(node=>{const r=node.getBoundingClientRect(),footer=node.querySelector('footer'),buttons=[...footer.querySelectorAll('button')];return {within:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight,overflow:node.scrollWidth>node.clientWidth+1,buttons:buttons.map(b=>{const x=b.getBoundingClientRect();return {label:b.textContent.trim(),hittable:b.contains(document.elementFromPoint(x.x+x.width/2,x.y+x.height/2))}})}})
  assert.equal(metrics.within,true);assert.equal(metrics.overflow,false);assert.ok(metrics.buttons.every(x=>x.hittable),JSON.stringify(metrics))
  const name=`detail-${viewport.width}x${viewport.height}-${colorScheme}.png`;await page.screenshot({path:join(out,name)});report.screenshots.push(name);if(viewport.width===1440&&colorScheme==='light')await dialog.screenshot({path:join(out,'detail-dialog-light.png')})
 }
 pass('1440/1024/390 与低高度视口浅深主题：操作区始终可见、可点，无弹窗横向溢出')
 await page.setViewportSize({width:1440,height:900});await page.emulateMedia({colorScheme:'light'})
 await dialog.getByRole('button',{name:'修改约定',exact:true}).click()
 await dialog.getByRole('heading',{name:'修改当前约定',exact:true}).waitFor()
 assert.equal(await dialog.evaluate(node=>!!node.querySelector('textarea')?.contains(document.activeElement)),true)
 assert.equal(await dialog.getByRole('button',{name:'确认保存',exact:true}).evaluate(b=>b.form?.id),'huohuo-mandate-agreement')
 const goalField=dialog.locator('#huohuo-mandate-agreement textarea').first()
 await goalField.fill('')
 await dialog.getByRole('button',{name:'确认保存',exact:true}).click()
 assert.equal(await goalField.evaluate(field=>field.validity.valueMissing),true)
 await dialog.getByRole('button',{name:'取消修改',exact:true}).click()
 assert.equal((await api('/mandates/'+failed.mandate.mandate_id)).revision.goal,failed.revision.goal)
 pass('独立操作区打开表单并聚焦，固定保存沿用原生必填校验；取消不修改约定')
 await dialog.getByRole('button',{name:'暂停委托',exact:true}).click()
 assert.equal(await dialog.getByRole('button',{name:'修改约定',exact:true}).isEnabled(),false)
 assert.equal((await api('/mandates/'+failed.mandate.mandate_id)).mandate.status,'tracking')
 await dialog.getByRole('button',{name:'确认暂停',exact:true}).click()
 await eventually(async()=>await dialog.getByRole('button',{name:'恢复委托',exact:true}).isVisible())
 assert.equal((await api('/mandates/'+failed.mandate.mandate_id)).mandate.status,'paused')
 await dialog.getByRole('button',{name:'恢复委托',exact:true}).click()
 await eventually(async()=>(await api('/mandates/'+failed.mandate.mandate_id)).mandate.status==='tracking')
 await dialog.getByRole('button',{name:'结束委托',exact:true}).click()
 await dialog.getByRole('button',{name:'取消',exact:true}).click()
 assert.equal((await api('/mandates/'+failed.mandate.mandate_id)).mandate.status,'tracking')
 pass('暂停需要确认、恢复使用原命令；结束可取消，确认期间禁止混合其他操作')
 await enter(many)
 await dialog.getByRole('button',{name:/^研究记录/}).click()
 await eventually(async()=>await dialog.locator('[id^="execution-"]').count()===5)
 await dialog.getByRole('button',{name:'下一页'}).click()
 await eventually(async()=>await dialog.locator('[id^="execution-"]').count()===Math.min(5,many.executions.length-5))
 pass('多次研究默认五条，翻页查看后续记录，不一次铺开全部历史')
 const target=many.executions.at(-1).execution_id
 await enter(many,target)
 await page.waitForFunction(id=>document.activeElement?.id==='execution-'+id,target).catch(async error=>{report.focus=await page.evaluate(()=>({id:document.activeElement?.id,tag:document.activeElement?.tagName,label:document.activeElement?.getAttribute('aria-label')}));throw error})
 assert.equal(await dialog.locator('[id^="execution-"]').count(),1)
 pass('深链准确定位更早记录，从目标开始读取，不展开所有中间记录')
 await page.reload();await page.locator('#huohuo-boot').waitFor({state:'detached'});await dialog.waitFor()
 await page.waitForFunction(id=>document.activeElement?.id==='execution-'+id,target)
 pass('刷新保留委托和精确记录定位')
 const decision=many.decisions.at(-1).decision_id
 await enter(many,undefined,decision)
 await page.waitForFunction(id=>document.activeElement?.id===id,decision)
 assert.equal(await dialog.locator('section[aria-label="复核与提醒记录"] > article').count(),1)
 await dialog.getByRole('button',{name:/^参考资料/}).click()
 assert.equal(await dialog.getByText('查看完整提醒内容',{exact:true}).count(),0)
 pass('提醒深链自动进入对应分区并聚焦旧记录，切换资料分区后不混排提醒内容')
 assert.deepEqual(errors,[]);report.status='passed'
}catch(error){report.status='failed';report.error=String(error).replace(/([?&]token=)[^&#\s]+/g,'$1[redacted]');await page.screenshot({path:join(out,'failure.png')});throw Error(report.error)}
finally{await browser.close();await writeFile(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))}
