// Isolated source-built DSH/SQLite fixture. No production data, provider or external delivery.
import assert from 'node:assert/strict'
import {readFile,writeFile,mkdir} from 'node:fs/promises'
import {resolve,join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
const base=resolve(process.env.HUOHUO_SMOKE_OUT||'artifacts/reminder-uat'),out=resolve('artifacts/activity-history-uat')
const runtime=JSON.parse(await readFile(join(base,'runtime.json'),'utf8'))
assert.equal(runtime.model,'controlled');assert.equal(runtime.provider,'synthetic');assert.ok(runtime.instance.startsWith(base+'/instances/'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'));assert.equal(config.host,'127.0.0.1');assert.ok(config.database.startsWith(runtime.instance+'/'))
await mkdir(out,{recursive:true})
// Age only the fresh synthetic fixture's terminal records to exercise genuine history pages.
await promisify(execFile)(config.python,['-c',`import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
 db.execute("UPDATE executions SET created_at=created_at-259200,updated_at=updated_at-259200 WHERE status IN ('succeeded','failed','interrupted')")
 db.execute("UPDATE notification_queue SET created_at=created_at-259200,updated_at=updated_at-259200")`,config.database])
const {chromium}=await import(process.env.HUOHUO_PLAYWRIGHT||'playwright')
const browser=await chromium.launch({channel:'chrome',headless:true}),context=await browser.newContext({viewport:{width:1440,height:1000},reducedMotion:'reduce'}),page=await context.newPage()
const report={status:'not-tested',environment:'真实 DSH/SQLite；独立合成历史，无真实模型或外发',checks:[],screenshots:[]},errors=[]
page.setDefaultTimeout(20000);page.on('pageerror',e=>errors.push(e.message))
const pass=name=>{report.checks.push({name,status:'passed'});console.log('passed: '+name)}
async function api(path,body){const response=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});assert.equal(response.status,200);return response.json()}
async function eventually(predicate){for(let i=0;i<80;i++){if(await predicate())return;await page.waitForTimeout(250)}throw Error('状态未按预期更新')}
async function fold(){for(let i=0;i<20;i++){const close=page.getByRole('button',{name:'收起这条提醒，事项仍保留',exact:true});if(!await close.count())return;await close.click()}}
const history=page.getByRole('region',{name:'历史记录',exact:true}),entries=history.locator('[data-history-entry]'),views=page.getByRole('navigation',{name:'动态视图',exact:true})
try{
 for(const item of (await api('/notifications/attention')).items)await api('/notifications/attention/respond',{id:item.id,action:'ignore',request_key:'history-empty-'+item.id})
 await page.goto(runtime.launchUrl);await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000});await page.locator('#huohuo-boot').waitFor({state:'detached'})
 const intro=page.getByRole('button',{name:'继续',exact:true});if(await intro.isVisible())await intro.click();await fold()
 await page.getByRole('button',{name:/^动态/}).click();await views.waitFor()
 await page.getByRole('heading',{name:'最近 48 小时暂无新变化',exact:true}).waitFor()
 for(const text of ['当前没有需要你处理的事项','有需要时，会优先显示在这里','最近 48 小时','按处理优先级组织；变化按时间倒序展示。未知状态不会当作零项或已完成。'])assert.equal(await page.getByText(text,{exact:true}).count(),0)
 assert.equal(await page.getByRole('heading',{name:'最新变化',exact:true}).count(),0)
 pass('删除无待处理提示、重复标题、时间标签和底部规则说明')
 async function motion(target,direction){
  const sampling=page.evaluate(async()=>{
   const nav=document.querySelector('nav[aria-label="动态视图"]'),marker=nav.querySelector('[data-sliding-pill]'),samples=[]
   await new Promise(resolve=>{let start;function frame(t){start??=t;const panel=document.querySelector('[data-activity-panel][data-active]'),style=getComputedStyle(panel),transform=new DOMMatrixReadOnly(style.transform);samples.push({view:panel.dataset.activityPanel,x:transform.m41,marker:marker.getBoundingClientRect().left,opacity:Number(style.opacity)});if(t-start<420)requestAnimationFrame(frame);else resolve()}requestAnimationFrame(frame)})
   return samples
  })
  await views.getByRole('button',{name:target==='history'?'历史记录':'最新变化',exact:true}).click()
  const samples=await sampling, moving=samples.filter(s=>s.view===target&&Math.abs(s.x)>.1&&s.opacity>.01)
  assert.ok(moving.length>=2,JSON.stringify(samples))
  const first=moving[0],last=moving.at(-1)
  assert.ok((last.x-first.x)*direction>0,JSON.stringify(moving))
  assert.ok((last.marker-first.marker)*direction>0,JSON.stringify(moving))
  report.motion??=[];report.motion.push({target,direction,frames:moving.length,contentDelta:last.x-first.x,indicatorDelta:last.marker-first.marker})
 }
 await page.emulateMedia({reducedMotion:'no-preference'})
 await motion('history',1);await motion('recent',-1)
 pass('真实动画逐帧验证：下划线与内容同步同方向滑动，反向切换也正确')
 for(const name of ['历史记录','最新变化','历史记录'])await views.getByRole('button',{name,exact:true}).click()
 await eventually(async()=>page.evaluate(()=>[...document.querySelectorAll('[data-activity-panel]')].every(p=>p.dataset.active?!p.hidden&&!p.inert:p.hidden&&p.inert)))
 assert.equal(await page.getByRole('region',{name:'最新变化',exact:true}).count(),0)
 pass('快速连续切换后仅当前视图可访问，旧动画不会隐藏新视图')
 await page.emulateMedia({reducedMotion:'reduce'});await views.getByRole('button',{name:'最新变化',exact:true}).click()
 assert.equal(await page.evaluate(()=>[...document.querySelectorAll('[data-activity-panel],nav[aria-label="动态视图"] [data-sliding-pill]')].flatMap(p=>p.getAnimations()).length),0)
 pass('减少动画设置下指示器与内容立即切换')
 await views.getByRole('button',{name:'历史记录',exact:true}).click();await history.waitFor();await eventually(async()=>await entries.count()===5)
 assert.equal(await page.getByRole('heading',{name:'最新变化',exact:true}).count(),0)
 assert.equal(await page.getByRole('heading',{name:'正在跟进',exact:true}).count(),0)
 assert.equal(await history.getByText(/查看更多历史/).count(),0)
 const original=await entries.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-history-entry')))
 await history.getByRole('button',{name:'下一页',exact:true}).click();assert.equal(await entries.count(),5)
 const second=await entries.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-history-entry')))
 assert.ok(second.every(id=>!original.includes(id)))
 assert.equal(await page.evaluate(()=>document.activeElement?.id),'activity-history-panel')
 pass('历史为同级独立视图；每页五条，翻页替换而不追加，焦点返回历史标题')
 await views.getByRole('button',{name:'最新变化',exact:true}).click();assert.equal(await history.count(),0)
 await views.getByRole('button',{name:'历史记录',exact:true}).click();assert.deepEqual(await entries.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-history-entry'))),second)
 pass('切换最新与历史不混排，返回历史保留当前分页')
 const filters=history.getByRole('group',{name:'筛选历史记录',exact:true})
 await filters.getByRole('button',{name:'研究结果',exact:true}).click();assert.equal(await history.getByText(/第 1 \//).count(),1)
 assert.equal(await history.getByText('提醒记录',{exact:true}).count(),0)
 await filters.getByRole('button',{name:'对话',exact:true}).click();await history.getByRole('heading',{name:'暂无对话历史',exact:true}).waitFor()
 assert.equal(await entries.count(),0);assert.equal(await history.getByRole('navigation',{name:'历史记录分页'}).count(),0)
 await history.getByRole('button',{name:'查看全部历史',exact:true}).click();assert.equal(await entries.count(),5)
 pass('四类筛选重置到第一页，无结果可清除筛选，不残留上一页内容')
 const mode=join(runtime.instance,'activity-mode.json')
 await writeFile(mode,JSON.stringify({mode:'mandates-error'}));await page.getByRole('button',{name:'刷新动态',exact:true}).click()
 await history.getByText('部分记录尚未读全或未能刷新，以下仅为已读取范围。',{exact:true}).waitFor()
 assert.equal(await entries.count(),5)
 await writeFile(mode,JSON.stringify({mode:'normal'}));await page.getByRole('button',{name:'刷新动态',exact:true}).click()
 await eventually(async()=>!await history.getByText('部分记录尚未读全或未能刷新，以下仅为已读取范围。',{exact:true}).count())
 pass('刷新失败保留历史及分页并明确旧范围，恢复读取后可继续浏览')
 for(const colorScheme of ['light','dark'])for(const width of [1440,1140,390]){
  await page.emulateMedia({colorScheme});await page.setViewportSize({width,height:width===390?844:1000})
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  const pager=history.getByRole('navigation',{name:'历史记录分页'});await pager.scrollIntoViewIfNeeded()
  for(const name of ['上一页','下一页']){const button=pager.getByRole('button',{name,exact:true});assert.ok(await button.evaluate(b=>{const r=b.getBoundingClientRect();return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}))}
  const file=`history-${width}-${colorScheme}.png`;await page.screenshot({path:join(out,file)});report.screenshots.push(file)
 }
 pass('1440/1140/390 浅深主题无横向溢出，分页在窄屏可见可点')
 await page.setViewportSize({width:1440,height:1000});await page.emulateMedia({colorScheme:'light'})
 await filters.getByRole('button',{name:'研究结果',exact:true}).click()
 await entries.first().getByRole('button',{name:'查看结果与依据',exact:true}).click()
 const detail=page.getByRole('dialog',{name:/委托详情/});await detail.waitFor()
 assert.match(await page.evaluate(()=>document.activeElement?.id||''),/^execution-/)
 await detail.getByRole('button',{name:/^关闭/}).click();await page.getByRole('button',{name:/^动态/}).click();await history.waitFor()
 pass('历史条目仍通过既有入口定位原执行，返回动态保留历史视图')
 await page.reload();await page.locator('#huohuo-boot').waitFor({state:'detached'});await page.getByRole('button',{name:/^动态/}).click();await history.waitFor();await fold()
 assert.equal(await views.getByRole('button',{name:'历史记录',exact:true}).getAttribute('aria-pressed'),'true')
 await history.screenshot({path:join(out,'history-panel.png')})
 await views.getByRole('button',{name:'最新变化',exact:true}).click();await page.getByRole('heading',{name:'最近 48 小时暂无新变化',exact:true}).waitFor();await page.screenshot({path:join(out,'recent-quiet.png')})
 pass('刷新保留历史视图，精简后的当前空态与历史内容保持分离')
 assert.deepEqual(errors,[]);report.status='passed'
}catch(error){report.status='failed';report.error=String(error).replace(/([?&]token=)[^&#\s]+/g,'$1[redacted]');await page.screenshot({path:join(out,'failure.png')});throw Error(report.error)}
finally{await browser.close();await writeFile(join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report))}
