// Real DSH shell + isolated smoke-skills --serve --evidence, synthetic content only.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/home-arrival-uat')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json')))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
const errors = [], report = { status: 'not-tested', model: 'controlled', source: 'synthetic', checks: [] }
page.on('pageerror', e => errors.push(e.message))
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed:', name) }
const home = () => page.locator('[data-huohuo-entry="ready"][data-arrival="true"]')
let firstEntry = true
async function enter(url = runtime.launchUrl) {
  await page.goto(url)
  await page.locator('#huohuo-boot').waitFor({ state: 'detached', timeout: 30000 })
  const notice = page.getByRole('button', { name: '继续', exact: true })
  if (firstEntry) {
    await notice.waitFor({ state:'visible', timeout:3000 }).catch(() => {})
    firstEntry = false
  }
  if (await notice.isVisible()) { await notice.click(); await notice.waitFor({state:'hidden'}) }
}
async function openHistory() {
  await page.getByRole('button', { name: '历史对话', exact: true }).click()
  await page.getByRole('dialog', { name: '历史对话' }).locator('li button').filter({ hasText: '出处受控回放' }).first().click()
  await page.locator('[data-huohuo-conversation][data-arrival="false"] [data-huohuo-evidence]').waitFor({ timeout: 30000 })
}
let release
const gate = new Promise(r => { release = r })
await context.route('**/huohuo-animated.glb', async route => { await gate; await route.continue() })
try {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await enter()
  await home().waitFor()
  const poster = page.locator('[data-huohuo-global-companion] [data-model-poster]')
  await page.waitForFunction(() => {
    const p=document.querySelector('[data-huohuo-global-companion] [data-model-poster]')
    return p?.complete && p.naturalWidth > 0 && getComputedStyle(p).opacity === '1' && getComputedStyle(p.closest('[data-huohuo-global-companion]')).visibility === 'visible'
  })
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(), 0)
  await page.screenshot({ path: join(out, 'slow-model-poster.png') })
  pass('4倍 CPU 限速且模型未返回时，首页和静态火火可见，无二次揭幕')
  release()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="ready"]').waitFor()
  await page.waitForTimeout(2600)
  assert.equal(Number(await page.locator('[data-huohuo-global-companion] canvas').getAttribute('data-turn-count') ?? 0), 0)
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(), 0)
  await page.screenshot({ path: join(out, 'home-ready.png') })
  pass('模型迟到后接替占位，不补播转身或入场')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await context.unroute('**/huohuo-animated.glb')
  const editor=page.locator('[contenteditable="true"]').first()
  await editor.fill('出处回放：请比较市场概况和海外市场波动，明确合成。')
  await editor.press('Enter')
  await page.locator('[data-huohuo-evidence]').waitFor({ timeout: 30000 })
  await page.getByText('正在处理', { exact:true }).waitFor({ state: 'hidden', timeout:30000 })
  const historyId=await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session')
  await enter()
  await home().waitFor()
  const homeId=await home().getAttribute('data-huohuo-session')
  assert.notEqual(homeId, historyId)
  assert.equal(await page.locator('[data-huohuo-evidence]').count(), 0)
  pass('历史会话后普通认证入口回到就绪首页')
  await editor.fill('保留这段首页草稿')
  await openHistory()
  assert.equal(await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session'), historyId)
  pass('历史对话仍可主动打开')
  await enter()
  await home().waitFor()
  assert.equal(await home().getAttribute('data-huohuo-session'), homeId)
  assert.equal(await editor.innerText(), '保留这段首页草稿')
  pass('普通重进复用空白会话，保留草稿')
  await page.reload()
  await home().waitFor()
  assert.equal(await home().getAttribute('data-huohuo-session'), homeId)
  assert.equal(await editor.innerText(), '保留这段首页草稿')
  pass('刷新不额外创建会话，草稿持久性保持')
  await openHistory()
  await page.getByRole('link', { name:'火火，回到首页' }).click()
  await home().waitFor()
  assert.equal(await editor.innerText(), '保留这段首页草稿')
  pass('点击品牌返回首页并保留原草稿')
  const deep=new URL(runtime.launchUrl); deep.hash=new URLSearchParams({'huohuo-view':'chat',session:historyId}).toString()
  await enter(deep.href)
  await page.locator('[data-huohuo-evidence]').waitFor({timeout:30000})
  assert.equal(await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session'),historyId)
  pass('定向历史链接冷启动不被默认首页抢占')
  await enter()
  await home().waitFor()
  await page.getByRole('button',{name:'持仓与自选',exact:true}).click()
  await enter()
  await home().waitFor()
  pass('上次停在业务面板，普通入口仍回首页')
  await context.route('**/huohuo-animated.glb', route=>route.abort())
  await page.emulateMedia({reducedMotion:'reduce',colorScheme:'dark'})
  await page.setViewportSize({width:390,height:844})
  await enter()
  await home().waitFor()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="failed"]').waitFor()
  await page.waitForFunction(()=>{const p=document.querySelector('[data-model-poster]');return p?.complete&&p.naturalWidth>0&&getComputedStyle(p).opacity==='1'})
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(),0)
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await page.screenshot({path:join(out,'narrow-model-failure.png')})
  pass('窄屏、减少动画、模型失败时静态火火和首页仍可用')
  assert.deepEqual(errors,[])
  report.status='passed'
} catch(error) {
  report.status='failed';report.error=String(error)
  console.error(error);await page.screenshot({path:join(out,'failure.png')}).catch(()=>{})
  console.log((await page.locator('body').innerText()).slice(0,2500));process.exitCode=1
} finally {
  release();await writeFile(join(out,'home-arrival-report.json'),JSON.stringify({...report,errors},null,2));await browser.close()
}
