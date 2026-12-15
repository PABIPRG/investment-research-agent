// 当前整合分支的受控 DSH/API/SQLite 回放。独立实例，不使用真实来源、模型或外发。
import assert from 'node:assert/strict'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve,join} from 'node:path'
const out=resolve(process.env.HUOHUO_SMOKE_OUT),runtime=JSON.parse(await readFile(join(out,'runtime.json'),'utf8'))
assert.equal(runtime.model,'controlled');assert.equal(runtime.provider,'synthetic');assert.ok(runtime.instance.startsWith(out+'/instances/'))
const config=JSON.parse(await readFile(join(runtime.instance,'instance.json'),'utf8'))
const seed=JSON.parse(await readFile(join(runtime.instance,'failure-seed.json'),'utf8'))
const {chromium}=await import(process.env.HUOHUO_PLAYWRIGHT)
const browser=await chromium.launch({channel:'chrome',headless:true}),page=await browser.newPage({viewport:{width:1440,height:1000},reducedMotion:'reduce'})
page.setDefaultTimeout(15000)
const report={status:'not-tested',model:'controlled',sources:'synthetic',checks:[],screenshots:[]},errors=[]
const pass=name=>{report.checks.push({name,status:'passed'});console.log('passed: '+name)}
page.on('pageerror',e=>errors.push(e.message))
async function api(path,body){const res=await fetch(`http://127.0.0.1:${config.port}${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${config.user_token}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});assert.equal(res.status,200);return res.json()}
const view=()=>api('/mandates/'+seed.mandates.baseline)
const dialog=()=>page.getByRole('dialog',{name:/委托详情/})
const editor=()=>page.locator('[contenteditable=true]').first()
async function fold(){await page.waitForTimeout(400);for(let i=0;i<12;i++){const b=page.getByRole('button',{name:'收起这条提醒，事项仍保留',exact:true});if(!await b.count())return;await b.click()}}
async function detail(mid=seed.mandates.baseline){const url=new URL(runtime.launchUrl);url.hash=new URLSearchParams({'huohuo-view':'mandates',mandate:mid}).toString();await page.goto(url.href);await dialog().waitFor();await fold();await dialog().getByRole('region',{name:'失败处理',exact:true}).waitFor()}
async function shot(name){await page.screenshot({path:join(out,name)});report.screenshots.push(name)}
try{
 await page.goto(runtime.launchUrl);await page.locator('[data-huohuo-navigation]').waitFor({timeout:30000});await page.locator('#huohuo-boot').waitFor({state:'detached'})
 const intro=page.getByRole('button',{name:'继续',exact:true});if(await intro.isVisible())await intro.click();await fold();await page.reload();await page.locator('[data-huohuo-navigation]').waitFor()
 pass('从当前进程认证入口进入真实首页，刷新可用')
 const initial=await view(),old=initial.failure_handling.execution_id
 assert.equal(initial.failure_handling.recovery_action,'retry_baseline')
 await detail()
 const failure=()=>dialog().getByRole('region',{name:'失败处理',exact:true})
 assert.match(await failure().innerText(),/资料来源不可用/);assert.match(await failure().innerText(),/等待成功基准/)
 pass('失败详情说明原因、影响与下一步，恢复动作由正式投影提供')
 for(const colorScheme of ['light','dark'])for(const [width,height] of [[1440,1000],[1024,768],[768,900],[390,844]]){
  await page.emulateMedia({colorScheme});await page.setViewportSize({width,height});await failure().getByRole('button',{name:'重新建立研究基准',exact:true}).scrollIntoViewIfNeeded()
  const metrics=await dialog().evaluate(el=>({overflow:el.scrollWidth>el.clientWidth+1,footer:[...el.querySelectorAll('footer button')].every(b=>{const r=b.getBoundingClientRect();return r.height>=36&&r.width>0&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})}))
  assert.equal(metrics.overflow,false);assert.equal(metrics.footer,true);await shot(`${colorScheme}-${width}.png`)
 }
 pass('1440/1024/768/390明暗主题无横向溢出，固定底部按钮可点击')
 await page.setViewportSize({width:1440,height:1000});await page.emulateMedia({colorScheme:'light'})
 await failure().getByRole('button',{name:'重新建立研究基准',exact:true}).click()
 const confirm=()=>dialog().getByRole('group',{name:'确认委托操作'})
 await confirm().waitFor();assert.equal((await view()).executions.length,initial.executions.length)
 await confirm().getByRole('button',{name:'取消',exact:true}).click();await confirm().waitFor({state:'detached'})
 assert.equal((await view()).generation,initial.generation)
 assert.ok(await failure().getByRole('button',{name:'重新建立研究基准',exact:true}).evaluate(el=>el===document.activeElement))
 pass('页面恢复确认前无执行，取消无写入并返回按钮焦点')
 await failure().getByRole('button',{name:'问火火怎么办',exact:true}).click()
 await editor().waitFor();await page.waitForFunction(()=>document.querySelector('[contenteditable=true]')?.textContent.includes('这次为什么没完成'))
 assert.equal((await view()).executions.length,initial.executions.length)
 await fold()
 await page.getByRole('button',{name:'发送消息',exact:true}).click()
 await page.getByText(/【受控模型，合成验收】已通过工具读取最新委托/).waitFor({timeout:45000})
 assert.equal((await view()).executions.length,initial.executions.length)
 const proof=(await readFile(join(runtime.instance,'proof.jsonl'),'utf8')).trim().split('\n').map(x=>JSON.parse(x))
 for(const name of ['get_mandate','get_research','research_events'])assert.ok(proof.some(x=>x.call===name&&x.mandate===seed.mandates.baseline&&x.execution===old))
 await shot('diagnosis.png');pass('正式委托/失败执行进入可编辑草稿，发送后真实工具读取，无自动重试')
 await editor().fill('保留我写到一半的问题')
 await page.getByRole('button',{name:/^动态/}).click();await fold()
 const item=(await api('/notifications/attention')).items.find(x=>x.mandate_id===seed.mandates.baseline&&x.execution_id===old)
 assert.ok(item);await page.locator(`[data-attention-id="${item.id}"]`).getByRole('button',{name:'问火火怎么办',exact:true}).click()
 await page.waitForFunction(()=>document.querySelector('[contenteditable=true]')?.textContent.includes('这次为什么没完成'))
 await page.getByRole('list', { name: '最近对话' }).locator('li button:not([aria-current=page])').first().click()
 await page.waitForFunction(()=>document.querySelector('[contenteditable=true]')?.textContent.includes('保留我写到一半的问题'))
 pass('统一异常提醒带入同一失败，原对话草稿保留')
 await page.getByRole('button',{name:'新对话',exact:true}).click();await page.locator('[data-huohuo-conversation][data-arrival="true"]').waitFor();await editor().waitFor()
 await editor().fill(`合成回放：重新建立研究基准 ${seed.mandates.baseline}`);await editor().press('Enter')
 const card=()=>page.locator('[data-question-key] > section')
 await card().waitFor({timeout:45000});await card().getByRole('radio',{name:'取消',exact:true}).click();await page.keyboard.press('Enter')
 await page.getByText(/【合成验收】已取消，未提交恢复操作/).waitFor({timeout:30000});assert.equal((await view()).generation,initial.generation)
 pass('聊天恢复经过原生确认，选取消后Enter无写入')
 await page.getByRole('button',{name:'新对话',exact:true}).click();await page.locator('[data-huohuo-conversation][data-arrival="true"]').waitFor();await editor().fill(`合成回放：重新建立研究基准 ${seed.mandates.baseline}`);await editor().press('Enter')
 await card().waitFor({timeout:45000});await card().getByRole('radio',{name:'确认执行',exact:true}).click();await page.keyboard.press('Enter')
 await page.getByText(/【合成验收】恢复命令已接受/).waitFor({timeout:30000});const accepted=await view();assert.equal(accepted.generation,initial.generation+1)
 assert.ok(accepted.executions.some(x=>x.execution_id===old&&x.status==='failed'))
 await shot('chat-confirmed.png');pass('聊天原生确认选第一项后Enter提交，创建新代次并保留旧失败')
 await api('/fixture/complete',{});const completed=await view();assert.equal(completed.failure_handling,null);assert.ok(completed.executions.some(x=>x.status==='succeeded'))
 await page.reload();await page.locator('[data-huohuo-navigation]').waitFor();assert.equal((await view()).failure_handling,null)
 pass('新正式成功结果持久化，刷新后失败投影消失，历史失败仍保留')
 await detail(seed.mandates.scheduled)
 const scheduled=await api('/mandates/'+seed.mandates.scheduled);assert.equal(scheduled.failure_handling.recovery_action,'retry_failed')
 await failure().getByRole('button',{name:'按当前资料补做一次',exact:true}).click();await confirm().waitFor();await page.keyboard.press('Enter');await confirm().waitFor({state:'detached'})
 await page.waitForTimeout(600);const makeup=await api('/mandates/'+seed.mandates.scheduled);assert.equal(makeup.failure_handling.recovery_action,null);assert.ok(makeup.failure_handling.recovering)
 await api('/fixture/complete',{});assert.equal((await api('/mandates/'+seed.mandates.scheduled)).failure_handling,null)
 pass('定时交付补做使用当前资料，页面确认只受理一次，新成功结束失败投影')
 await dialog().getByRole('button',{name:/关闭.*委托详情/}).click()
 for(const mode of ['error','denied']){
  await writeFile(join(runtime.instance,'failure-mode.json'),JSON.stringify({mode}));await page.getByRole('button',{name:'刷新记录',exact:true}).click()
  const alert=page.getByRole('alert').first();await alert.waitFor()
  assert.match(await alert.innerText(), mode==='denied' ? /重新登录/ : /暂时没能更新/)
  assert.equal(await page.getByRole('heading',{name:'还没有持续跟进的委托'}).count(),0)
  await writeFile(join(runtime.instance,'failure-mode.json'),JSON.stringify({mode:''}));await page.getByRole('button',{name:'刷新记录',exact:true}).click();await page.waitForTimeout(500)
 }
 pass('读取503与403显示失败状态，不伪装为空或允许恢复')
 assert.deepEqual(errors,[]);report.status='passed'
}catch(e){report.error=e.message;await writeFile(join(out,'failed-dom.txt'),await page.locator('body').innerText());await shot('failed.png');throw e}finally{await writeFile(join(out,'uat-report.json'),JSON.stringify(report,null,2));await browser.close()}
