// Real DSH shell + isolated smoke-skills --serve --evidence, synthetic content only.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/home-arrival-uat')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json')))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HUOHUO_BROWSER_PATH
    ? { executablePath: process.env.HUOHUO_BROWSER_PATH, args: ['--enable-unsafe-swiftshader'] }
    : { channel: 'chrome' }),
})
const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 1000 } })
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
  await page.getByRole('list', { name: '最近对话' }).locator('li button').filter({ hasText: '出处受控回放' }).first().click()
  await page.locator('[data-huohuo-conversation][data-arrival="false"] [data-huohuo-evidence]').waitFor({ timeout: 30000 })
}
let release
const gate = new Promise(r => { release = r })
await context.route('**/huohuo-animated.glb', async route => { await gate; await route.continue() })
try {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  await enter()
  await page.locator('[data-workspaces="ready"]').waitFor()
  const folder = page.getByLabel('对话工作区目录', { exact: true })
  if (await folder.isVisible()) {
    const useFolder = page.getByRole('button', { name: '使用这个文件夹', exact: true })
    await useFolder.waitFor()
    assert.equal(await page.locator('[data-huohuo-account]').count(), 0)
    await folder.click()
    await folder.fill(join(runtime.instance, 'workspace'))
    await useFolder.click()
    pass('新实例只显示工作区准备表单，账户不覆盖输入')
  }
  await home().waitFor()
  const poster = page.locator('[data-huohuo-global-companion] [data-model-poster]')
  await page.waitForFunction(() => {
    const p = document.querySelector('[data-huohuo-global-companion] [data-model-poster]')
    return (
      p?.complete &&
      p.naturalWidth > 0 &&
      getComputedStyle(p).opacity === '1' &&
      getComputedStyle(p.closest('[data-huohuo-global-companion]')).visibility === 'visible'
    )
  })
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(), 0)
  await page.screenshot({ path: join(out, 'slow-model-poster.png') })
  pass('4倍 CPU 限速且模型未返回时，首页和静态火火可见，无二次揭幕')
  release()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="ready"]').waitFor()
  if (await page.evaluate(() => 'transferControlToOffscreen' in HTMLCanvasElement.prototype && 'Worker' in window)) {
    assert.ok(page.workers().some(worker => worker.url().endsWith('/companion/scene-worker.js')))
    pass('支持离屏画布时由独立线程加载模型并完成首帧')
  }
  await page.waitForTimeout(2600)
  assert.equal(
    Number(
      (await page.locator('[data-huohuo-global-companion] canvas').getAttribute('data-turn-count')) ?? 0,
    ),
    0,
  )
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(), 0)
  await page.screenshot({ path: join(out, 'home-ready.png') })
  pass('模型迟到后接替占位，不补播转身或入场')
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await context.unroute('**/huohuo-animated.glb')
  await page.reload()
  await home().waitFor()
  await page.locator('[data-huohuo-navigation]').getByText('我的委托', { exact: true }).click()
  await page.getByText('还没有持续跟进的委托', {exact: true}).waitFor()
  await page.getByRole('button', {name: '刷新记录'}).click()
  await page.waitForTimeout(2000)
  await page.getByText('还没有持续跟进的委托', {exact: true}).waitFor()
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
    .some(r => /\/companion\/(renderer|player|scene-worker)\.js$/.test(r.name))), false)
  assert.equal(page.workers().some(worker => worker.url().endsWith('/companion/scene-worker.js')), false)
  pass('首页立即切到委托可刷新空列表，隐藏期间不加载三维渲染器')
  await page.getByRole('link', { name: '火火，回到首页' }).click()
  await home().waitFor()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="ready"]').waitFor()
  pass('返回首页后恢复加载并显示模型')
  await page.addInitScript(() => {
    if (sessionStorage.getItem('companion-no-offscreen')) {
      sessionStorage.removeItem('companion-no-offscreen')
      Object.defineProperty(HTMLCanvasElement.prototype, 'transferControlToOffscreen', {value: undefined})
    }
  })
  await page.evaluate(() => sessionStorage.setItem('companion-no-offscreen', '1'))
  await page.reload()
  await home().waitFor()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="ready"]').waitFor()
  assert.equal(page.workers().some(worker => worker.url().endsWith('/companion/scene-worker.js')), false)
  pass('无离屏画布时仍可显示原模型')
  await page.reload()
  await home().waitFor()
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.fill('出处回放：请比较市场概况和海外市场波动，明确合成。')
  await editor.press('Enter')
  await page.locator('[data-huohuo-evidence]').waitFor({ timeout: 30000 })
  await page.getByText('正在处理', { exact: true }).waitFor({ state: 'hidden', timeout: 30000 })
  const historyId = await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session')
  await enter()
  await home().waitFor()
  const homeId = await home().getAttribute('data-huohuo-session')
  assert.notEqual(homeId, historyId)
  assert.equal(await page.locator('[data-huohuo-evidence]').count(), 0)
  pass('历史会话后普通认证入口回到就绪首页')
  await editor.fill('保留这段首页草稿')
  await page.getByRole('button', { name: '帮我理一理研究思路' }).waitFor()
  assert.equal(await page.getByRole('button', { name: '帮我理一理研究思路' }).isDisabled(), true)
  await openHistory()
  assert.equal(
    await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session'),
    historyId,
  )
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
  await page.getByRole('link', { name: '火火，回到首页' }).click()
  await home().waitFor()
  assert.equal(await editor.innerText(), '保留这段首页草稿')
  pass('点击品牌返回首页并保留原草稿')
  const deep = new URL(runtime.launchUrl)
  deep.hash = new URLSearchParams({ 'huohuo-view': 'chat', session: historyId }).toString()
  await enter(deep.href)
  await page.locator('[data-huohuo-evidence]').waitFor({ timeout: 30000 })
  assert.equal(
    await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session'),
    historyId,
  )
  pass('定向历史链接冷启动不被默认首页抢占')
  await enter()
  await home().waitFor()
  await page.getByRole('button', { name: '持仓与自选', exact: true }).click()
  await enter()
  await home().waitFor()
  pass('上次停在业务面板，普通入口仍回首页')
  await context.route('**/huohuo-animated.glb', (route) => route.abort())
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await page.setViewportSize({ width: 390, height: 844 })
  await enter()
  await home().waitFor()
  await page.locator('[data-huohuo-global-companion] [data-companion-model="failed"]').waitFor()
  await page.waitForFunction(() => {
    const p = document.querySelector('[data-model-poster]')
    return p?.complete && p.naturalWidth > 0 && getComputedStyle(p).opacity === '1'
  })
  assert.equal(await page.locator('[data-huohuo-intro-message]').count(), 0)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.screenshot({ path: join(out, 'narrow-model-failure.png') })
  pass('窄屏、减少动画、模型失败时静态火火和首页仍可用')
  // Keep the real shell/placement logic. Only the in-app feed is synthetic.
  await page.route('**/api/huohuo/app-notifications*', (route) =>
    route.fulfill({
      json: {
        scope: 'a'.repeat(32),
        items: [
          {
            id: 'layout-fixture',
            kind: 'test',
            persistent: true,
            created_at: Date.now() / 1000,
            title: '合成提醒',
            body: '检查窗口尺寸变化后提醒是否遮挡输入框和快捷问题。',
          },
        ],
      },
    }),
  )
  for (const [width, height] of [
    [1440, 940],
    [390, 844],
    [375, 640],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    const selector =
      height === 640 ? 'button[data-huohuo-reminder="collapsed"]' : 'aside[data-huohuo-reminder]'
    await page.locator(selector).waitFor()
    await page.waitForFunction((selector) => {
      const reminder = document.querySelector(selector)
      const card = reminder?.getBoundingClientRect()
      if (!card || !card.height || card.top < -1 || card.bottom > innerHeight + 1 ||
          card.left < -1 || card.right > innerWidth + 1) return false
      const badge = reminder.dataset.huohuoReminder === 'collapsed'
      if (badge && (!reminder.closest('header') ||
          !reminder.contains(document.elementFromPoint(card.x + card.width / 2, card.y + card.height / 2)))) return false
      return ['[data-huohuo-arrival] h2', '[data-composer-seat]', '[data-huohuo-quick]'].every((query) => {
        const box = document.querySelector(query)?.getBoundingClientRect()
        if (!box || box.height <= 0) return false
        return badge ? card.bottom <= box.top : box.right <= card.left || box.bottom <= card.top
      })
    }, selector)
    assert.equal(await editor.innerText(), '保留这段首页草稿')
  }
  pass('首页为提醒留出空间，短屏收成角标，放宽后恢复，草稿仍在')
  await page.getByRole('button', { name: '收起这条提醒，事项仍保留' }).click()
  await page.getByRole('button', { name: '打开菜单' }).click()
  await page.getByRole('navigation').getByRole('button', { name: '持仓与自选' }).click()
  await page.getByText('还没有记录持仓', { exact: true }).waitFor()
  const add = page.getByRole('button', { name: '添加持仓', exact: true }).last()
  assert.ok(
    await add.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && Math.abs(box.left + box.right - innerWidth) < 16
    }),
  )
  await add.click()
  const dialog = page.getByRole('dialog', { name: '添加持仓', exact: true })
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  for (const name of [/^持仓 0/, /^自选 0/, /^操作记录$/, /^修订历史$/]) {
    await page.getByRole('tab', { name }).click()
    assert.equal(await page.getByText('左右滚动查看完整列', { exact: true }).count(), 0)
  }
  pass('空持仓入口位于窄屏中央，可打开及取消，四个空列表都无横向滚动提示')
  assert.deepEqual(errors, [])
  report.status = 'passed'
} catch(error) {
  report.status='failed';report.error=String(error)
  console.error(error);await page.screenshot({path:join(out,'failure.png')}).catch(()=>{})
  console.log((await page.locator('body').innerText()).slice(0,2500));process.exitCode=1
} finally {
  release();await writeFile(join(out,'home-arrival-report.json'),JSON.stringify({...report,errors},null,2));await browser.close()
}
