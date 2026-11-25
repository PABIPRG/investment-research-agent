// Real DSH and persisted SQLite fixture; controlled model/data, no external channels.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {notificationLoop} from '../lib/distribution/notification-worker.js'
const base=resolve(process.env.HUOHUO_SMOKE_OUT||'artifacts/reminder-uat'),out=resolve('artifacts/activity-density-uat')
const runtime=JSON.parse(await readFile(join(base,'runtime.json'),'utf8'))
assert.equal(runtime.model,'controlled');assert.equal(runtime.provider,'synthetic');assert.ok(runtime.instance.startsWith(base+'/instances/'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'));assert.equal(config.host,'127.0.0.1')
await mkdir(out,{recursive:true})
const {chromium}=await import(process.env.HUOHUO_PLAYWRIGHT||'playwright')
const browser=await chromium.launch({channel:'chrome',headless:true}),context=await browser.newContext({viewport:{width:1920,height:1080},reducedMotion:'reduce'}),page=await context.newPage()
const controller=new AbortController(),delivery=notificationLoop(config,controller.signal)
const report={status:'not-tested',environment:'真实 DSH/SQLite，隔离合成数据，仅应用内投递',checks:[],screenshots:[]},errors=[]
page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message))
const pass=name=>{report.checks.push({name,status:'passed'});console.log('passed: '+name)}
async function api(path){const response=await fetch(`http://127.0.0.1:${config.port}${path}`,{headers:{Authorization:`Bearer ${config.user_token}`}});assert.equal(response.status,200);return response.json()}
async function eventually(predicate){for(let i=0;i<80;i++){if(await predicate())return;await page.waitForTimeout(250)}throw Error('状态未按预期更新')}
async function fold(){for(let i=0;i<20;i++){const close=page.getByRole('button',{name:'收起这条提醒，事项仍保留',exact:true});if(!await close.count())return;await close.click()}}
const section=page.getByRole('region',{name:'需要你处理'}),rows=section.locator('article[data-attention-id]')
try{
 const pending=(await api('/notifications/attention')).items;assert.ok(pending.length>6)
 await page.goto(runtime.launchUrl);await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000});await page.locator('#huohuo-boot').waitFor({state:'detached'})
 const intro=page.getByRole('button',{name:'继续',exact:true});if(await intro.isVisible())await intro.click();await fold()
 await page.getByRole('button',{name:/^动态/}).click();await section.waitFor()
 assert.equal(await rows.count(),6)
 assert.equal(await rows.first().locator('details').evaluate(el=>el.open),false)
 pass('待处理默认六张卡片，说明和渠道回执默认收起')
 for(const colorScheme of ['light','dark'])for(const width of [1920,1440,1024,390]){
  await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:width===390?844:1080});await fold()
  const metrics=await rows.first().evaluate(node=>{const box=node.getBoundingClientRect(),group=node.querySelector('[role="group"]'),buttons=[...group.querySelectorAll('button')],rects=buttons.map(b=>b.getBoundingClientRect());return {height:box.height,groupWidth:group.getBoundingClientRect().width,gaps:rects.slice(1).map((r,i)=>r.left-rects[i].right),buttons:buttons.map(b=>{const r=b.getBoundingClientRect();return {within:r.left>=0&&r.right<=innerWidth,hittable:b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}})}})
  assert.ok(metrics.buttons.every(b=>b.within&&b.hittable),JSON.stringify(metrics));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  if(width>=1440){assert.ok((await section.boundingBox()).height<=600);assert.ok(metrics.height<=250,JSON.stringify(metrics));assert.ok(metrics.gaps.every(g=>g>=0&&g<=10),JSON.stringify(metrics))}
  const columns=width>=1200?3:width>=700?2:1
  const positions=await rows.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width}}))
  assert.equal(new Set(positions.map(r=>Math.round(r.left))).size,columns)
  assert.ok(positions.every(r=>Math.abs(r.width-positions[0].width)<1))
  const file=`activity-${width}-${colorScheme}.png`;await page.screenshot({path:join(out,file)});report.screenshots.push(file)
 }
 await page.setViewportSize({width:1440,height:1080});await page.emulateMedia({colorScheme:'light'});await section.screenshot({path:join(out,'attention-cards.png')})
 pass('1920/1440/1024/390 双主题无横向溢出，按钮相邻可点；三/二/一列卡片且按钮相邻、末行卡片不拉伸')
 await page.setViewportSize({width:1440,height:1080});await page.emulateMedia({colorScheme:'light'})
 const first=rows.first(),id=await first.getAttribute('data-attention-id'),original=pending.find(x=>x.id===id)
 await first.getByText(/^说明与送达/).click();assert.equal(await first.locator('details').evaluate(el=>el.open),true)
 assert.ok((await first.locator('details').innerText()).includes(original.body));await first.getByText(/^说明与送达/).click()
 pass('摘要后的完整说明和渠道回执可按需展开、收起')
 await section.getByRole('button',{name:/查看更多待处理事项/}).click();assert.equal(await rows.count(),Math.min(12,pending.length))
 pass('更多事项按六张分批加载，不一次展开所有待处理项')
 await first.getByRole('button',{name:'1 小时后提醒',exact:true}).click();await eventually(async()=>(await api('/notifications/attention')).items.some(x=>x.id===id&&x.snooze_until>Date.now()/1000))
 await first.getByRole('button',{name:'忽略此项',exact:true}).click();assert.equal(await first.getByRole('button',{name:'去处理',exact:true}).isEnabled(),false)
 assert.equal((await api('/notifications/attention')).items.length,pending.length)
 await first.getByRole('button',{name:'取消',exact:true}).click();assert.equal((await api('/notifications/attention')).items.length,pending.length)
 pass('稍后提醒持久保存；忽略需确认，取消不改变事项，确认期间其他操作禁用')
 const executable=pending.find(x=>x.execution_id);assert.ok(executable)
 await section.locator(`[data-attention-id="${executable.id}"]`).getByRole('button',{name:'去处理',exact:true}).click()
 const dialog=page.getByRole('dialog',{name:/委托详情/});await dialog.waitFor()
 await page.waitForFunction(execution=>document.activeElement?.id==='execution-'+execution,executable.execution_id)
 assert.equal((await api('/notifications/attention')).items.length,pending.length)
 await dialog.getByRole('button',{name:/^关闭/}).click()
 await page.getByRole('button',{name:/^动态/}).click();await section.waitFor();await fold()
 await first.getByRole('button',{name:'忽略此项',exact:true}).click();await first.getByRole('button',{name:'确认忽略',exact:true}).click()
 await eventually(async()=>(await api('/notifications/attention')).items.length===pending.length-1)
 pass('紧凑操作仍直达原执行，查看不解决；明确确认忽略后服务端移除同一事项')
 const followup=page.locator('section[aria-labelledby="activity-followup-title"]')
 assert.ok(await followup.locator(':scope > article').count()<=3)
 assert.equal(await followup.locator('details[open]').count(),0)
 pass('正在跟进默认最多三项，完整委托内容按需展开')
 let remaining=(await api('/notifications/attention')).items.length
 while(remaining>4){
  if(remaining>6){const more=section.getByRole('button',{name:/查看更多待处理事项/});if(await more.count())await more.click()}
  const card=rows.last();await card.getByRole('button',{name:'忽略此项',exact:true}).click();await card.getByRole('button',{name:'确认忽略',exact:true}).click()
  remaining--;await eventually(async()=>(await api('/notifications/attention')).items.length===remaining);await eventually(async()=>await rows.count()===remaining)
  if(remaining<=6){
   const positions=await rows.evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,top:r.top,width:r.width}}))
   assert.equal(new Set(positions.map(r=>Math.round(r.top))).size,2)
   assert.ok(positions.every(r=>Math.abs(r.width-positions[0].width)<1))
   assert.ok(Math.abs(positions[3].left-positions[0].left)<1)
   const file=`cards-${remaining}.png`;await section.screenshot({path:join(out,file)});report.screenshots.push(file)
  }
 }
 pass('实际持久事项数量6/5/4：分别3+3、3+2、3+1，末行保持卡宽且从左排列')
 assert.deepEqual(errors,[]);report.status='passed'
}catch(error){report.status='failed';report.error=String(error).replace(/([?&]token=)[^&#\s]+/g,'$1[redacted]');await page.screenshot({path:join(out,'failure.png')});throw Error(report.error)}
finally{controller.abort();await delivery;await browser.close();await writeFile(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))}
