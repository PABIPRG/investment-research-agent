// smoke-skills --serve --evidence: actual DSH UI + isolated synthetic evidence ledger.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/evidence-uat')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({
  headless: true,
  ...(process.env.HUOHUO_BROWSER_PATH
    ? { executablePath: process.env.HUOHUO_BROWSER_PATH, args: ['--enable-unsafe-swiftshader'] }
    : { channel: 'chrome' }),
})
const context = await browser.newContext({
  locale: 'zh-CN',
  viewport: { width: 1440, height: 1000 },
  reducedMotion: 'reduce',
})
const page = await context.newPage()
const errors = []
page.on('pageerror', e => { errors.push(e.message); console.log('pageerror:',e.message) })
const report = { status: 'not-tested', model: 'controlled', source: 'synthetic', checks: [] }
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed:', name) }
const index = () => page.locator('[data-huohuo-evidence]')
const receipt = page.locator('[data-rightbar-col] iframe')
const closePane = page.getByRole('button', { name: '关闭出处', exact: true })
const cited = () => page.locator('a.huohuo-citation:visible')
async function snapshot(name) { await page.screenshot({ path: join(out, name + '.png') }) }
async function history() {
  await readyHome()
  await page.getByRole('list', { name: '最近对话' }).locator('li button').filter({ hasText: '出处受控回放' }).first().click()
  await index().waitFor({ timeout: 30000 })
}
async function readyHome() {
  await page
    .locator('[data-huohuo-entry="ready"][data-arrival="true"] [data-composer-input]:visible')
    .first()
    .waitFor({ timeout: 60000 })
}
async function focusedReceipt() {
  await page.waitForFunction(() => {
    const row = document.activeElement
    return row?.hasAttribute('data-evidence-href') && row.textContent?.includes('合成快讯：海外市场波动')
  })
}
try {
  await page.goto(runtime.launchUrl)
  assert.equal(new URL(page.url()).searchParams.has('token'), false)
  await page.locator('#huohuo-boot').waitFor({ state: 'detached' })
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('[role="dialog"] button')].some((e) => e.textContent === '继续') ||
      [...document.querySelectorAll('[contenteditable="true"]')].some(
        (e) => e.getBoundingClientRect().height > 0 && !e.closest('[inert]'),
      ),
  )
  const intro = page.getByRole('button', { name: '继续', exact: true })
  if (await intro.isVisible()) {
    await intro.click()
    await intro.waitFor({ state: 'hidden' })
  }
  const editor = page.locator('[contenteditable="true"]').first()
  await page.locator('[data-workspaces="ready"]').waitFor()
  const folder = page.getByLabel('对话工作区目录', { exact: true })
  await folder.or(editor).first().waitFor()
  if (await folder.isVisible()) {
    const useFolder = page.getByRole('button', { name: '使用这个文件夹', exact: true })
    await useFolder.waitFor()
    await folder.click()
    await folder.fill(join(runtime.instance, 'workspace'))
    await useFolder.click()
  }
  await readyHome()
  await page.reload()
  await readyHome()
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await editor.fill('出处回放：请比较市场概况和海外市场波动，明确合成。')
  await editor.press('Enter')
  await index().getByText('更新中…').waitFor({ timeout: 30000 })
  assert.equal(await index().count(), 1)
  assert.equal(await page.getByText('查看当次数据出处', { exact: true }).count(), 0)
  assert.equal(await page.getByText('正在读取资料', { exact: true }).count(), 0)
  await cited().first().waitFor()
  await snapshot('running')
  // Streaming replaces the live index with a native turn tail. Observe the focus
  // event on that exact live index before a subsequent chunk can replace its row.
  const liveFocus = index().evaluate(
    (root) =>
      new Promise((resolve) => {
        const listen = (event) => {
          if (!event.target.hasAttribute('data-evidence-href')) return
          clearTimeout(timeout)
          root.removeEventListener('focusin', listen)
          resolve(event.target.dataset.evidenceNumber)
        }
        const timeout = setTimeout(() => {
          root.removeEventListener('focusin', listen)
          resolve(null)
        }, 10000)
        root.addEventListener('focusin', listen)
      }),
  )
  await cited().first().click()
  assert.equal(await liveFocus, '1')
  pass('认证进入真实产品；运行中一个出处区逐步更新、脚注可定位，工具详情不重复铺列表')
  await page.locator('[data-chat-flow-kind="turn-tail"] [data-huohuo-evidence]').waitFor({ timeout: 60000 })
  await index().getByText('合成快讯：海外市场波动', { exact: true }).waitFor({ state: 'attached' })
  await receipt.waitFor()
  const saved = receipt.contentFrame().getByRole('link', { name: '上证指数', exact: true })
  await saved.waitFor()
  const linkInPane = page.getByRole('link', { name: '在新标签页打开', exact: true })
  const rootHref = await linkInPane.getAttribute('href')
  const entryHref = await saved.getAttribute('href')
  await saved.click()
  const back = page.getByRole('button', { name: '返回留存条目', exact: true })
  await back.waitFor()
  await receipt.waitFor()
  assert.equal(await linkInPane.getAttribute('href'), entryHref)
  assert.notEqual(entryHref, rootHref)
  await back.click()
  await saved.waitFor()
  assert.equal(await linkInPane.getAttribute('href'), rootHref)
  pass('在同一份资料内浏览留存条目并返回，新标签页入口跟随当前条目')
  await closePane.click()
  assert.equal(await index().count(), 1)
  assert.equal(await page.locator('[data-chat-flow-kind="huohuo-evidence-index"]').count(), 0)
  assert.equal(await cited().count(), 3)
  assert.deepEqual(await cited().evaluateAll((es) => es.map((e) => e.dataset.hhCitation)), [
    '[1]',
    '[2]',
    '[2]',
  ])
  const fold = index().locator(':scope > details')
  const summary = fold.locator(':scope > summary')
  assert.equal(await fold.getAttribute('open'), null)
  await summary.click()
  const extra = fold.locator('details > summary')
  assert.match(await extra.innerText(), /另查 1 份未引用资料/)
  await extra.click()
  await index().getByRole('link', { name: '板块排行', exact: true }).waitFor()
  await summary.click()
  pass('完成后原生尾部展示同一索引；重复引用去重，未引用查询独立折叠')
  const fork = page.locator('[data-chat-flow-kind="turn-tail"]').getByRole('button', { name: /分支/ })
  assert.equal(await fork.isEnabled(), true)
  pass('原生消息分支仍可操作，显示投影不成为额外消息')
  const popups = []
  context.on('page', (popup) => popups.push(popup))
  await cited().nth(1).click()
  await focusedReceipt()
  assert.equal(popups.length, 0)
  await page.waitForFunction(() => {
    const r = document.activeElement?.getBoundingClientRect()
    return r && r.top >= 0 && r.bottom < innerHeight
  })
  await receipt.waitFor()
  assert.match(await receipt.contentFrame().locator('body').innerText(), /合成快讯：海外市场波动/)
  const currentNav = page.locator('[data-huohuo-navigation] button[aria-current="page"]')
  assert.equal(await currentNav.count(), 1)
  assert.match(await currentNav.innerText(), /出处受控回放/)
  assert.match(await currentNav.getAttribute('title'), /出处受控回放.*\n.+\d{2}:\d{2}:\d{2}/)
  const recent = page.getByRole('button', { name: '最近对话', exact: true })
  const sessions = page.getByRole('list', { name: '最近对话' })
  const currentId = await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session')
  await recent.press('Enter')
  assert.equal(await recent.getAttribute('aria-expanded'), 'false')
  assert.equal(await sessions.isVisible(), false)
  assert.equal(await currentNav.count(), 1)
  await recent.press('Space')
  assert.equal(await recent.getAttribute('aria-expanded'), 'true')
  await sessions.getByRole('button', { name: /出处受控回放/ }).first().waitFor()
  await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
  await recent.click()
  assert.equal(await recent.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.getByRole('dialog', { name: '历史对话' }).count(), 0)
  assert.match(await currentNav.innerText(), /出处受控回放/)
  assert.equal(await page.locator('[data-huohuo-conversation]').getAttribute('data-huohuo-session'), currentId)
  assert.ok(await receipt.isVisible())
  pass('最近对话可用键盘就地收展，折叠侧栏从时钟展开，不打断当前会话与右侧出处')
  await snapshot('desktop-focused')
  await cited().nth(2).focus()
  await page.keyboard.press('Enter')
  await focusedReceipt()
  await page.keyboard.press('Escape')
  await receipt.waitFor({ state: 'detached' })
  assert.equal(
    await cited()
      .nth(2)
      .evaluate((el) => document.activeElement === el),
    true,
  )
  pass('鼠标和键盘脚注定位当前条目，在原生右栏对照，Esc 关闭并恢复焦点')
  const inspect = index().getByRole('button', { name: /对照查看合成快讯/ })
  await inspect.click()
  await receipt.waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  const mobile = page.getByRole('dialog', { name: '数据出处' })
  await mobile.waitFor()
  await page.evaluate(() => {
    const v = window.visualViewport
    for (const [name, value] of Object.entries({ width: 312, height: 410, offsetLeft: 28, offsetTop: 72 }))
      Object.defineProperty(v, name, { value, configurable: true })
    v.dispatchEvent(new Event('resize'))
  })
  assert.ok(await closePane.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const v = window.visualViewport
    return r.left >= v.offsetLeft && r.right <= v.offsetLeft + v.width &&
      r.top >= v.offsetTop && r.bottom <= v.offsetTop + v.height &&
      el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
  }), '放大后出处关闭按钮被遮挡')
  await snapshot('pane-mobile-offset')
  await page.evaluate(() => {
    const v = window.visualViewport
    for (const name of ['width', 'height', 'offsetLeft', 'offsetTop']) delete v[name]
    v.dispatchEvent(new Event('resize'))
  })
  await mobile.locator('iframe').contentFrame().getByText('查看记录详情', { exact: true }).click()
  await page.keyboard.press('Escape')
  await receipt.waitFor({ state: 'detached' })
  assert.ok(await inspect.evaluate((el) => document.activeElement === el))
  await inspect.click()
  await mobile.waitFor()
  await page.setViewportSize({ width: 1440, height: 1000 })
  await mobile.waitFor({ state: 'detached' })
  await receipt.contentFrame().getByText('查看记录详情', { exact: true }).click()
  await page.keyboard.press('Escape')
  await receipt.waitFor({ state: 'detached' })
  assert.ok(await inspect.evaluate((el) => document.activeElement === el))
  pass('侧栏只标记当前会话，跨宽窄布局保留资料，详情内按 Esc 返回原入口')
  const opened = context.waitForEvent('page')
  await index().getByRole('link', { name: '合成快讯：海外市场波动', exact: true }).click()
  const detail = await opened
  await detail.waitForLoadState()
  assert.match(await detail.locator('body').innerText(), /合成快讯：海外市场波动/)
  await detail.close()
  pass('底部条目可打开经认证的当次留存详情')
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
      await cited().last().click()
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-evidence-href'))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      assert.ok(
        await index().evaluate((el) => {
          const r = el.getBoundingClientRect()
          return r.left >= 0 && r.right <= innerWidth + 1
        }),
      )
      await page.waitForTimeout(450) // Capture the settled native smooth scroll, not its first frame.
      const contrast = await index()
        .getByRole('link', { name: '合成快讯：海外市场波动', exact: true })
        .evaluate((el) => {
          const luminance = (value) => {
            const ctx = document.createElement('canvas').getContext('2d')
            ctx.fillStyle = value
            ctx.fillRect(0, 0, 1, 1)
            const rgb = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => {
              v /= 255
              return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
            })
            return rgb.reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0)
          }
          const a = luminance(getComputedStyle(el).color),
            b = luminance(getComputedStyle(el.closest('li')).backgroundColor)
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        })
      assert.ok(contrast >= 4.5, `出处聚焦链接对比度不足：${contrast}`)
      await snapshot(`${width}-${colorScheme}`)
      if (width === 390) {
        assert.equal(await receipt.count(), 0)
        await index()
          .getByRole('button', { name: /对照查看合成快讯/ })
          .click()
        await page.getByRole('dialog', { name: '数据出处' }).waitFor()
      }
      await receipt.waitFor()
      assert.match(await receipt.contentFrame().locator('body').innerText(), /合成快讯：海外市场波动/)
      await snapshot(`pane-${width}-${colorScheme}`)
      await closePane.click()
      await receipt.waitFor({ state: 'detached' })
    }
  }
  pass('1440px / 390px 明暗模式无横向溢出，引用定位可用')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.reload()
  await history()
  assert.deepEqual(await cited().evaluateAll((es) => es.map((e) => e.dataset.hhCitation)), [
    '[1]',
    '[2]',
    '[2]',
  ])
  await cited().nth(1).click()
  await focusedReceipt()
  pass('刷新重访后从持久事件恢复相同索引与跳转')
  await closePane.click()
  await page.route(
    '**/api/huohuo/source-evidence?*',
    (route) => route.fulfill({ status: 503, body: '', contentType: 'text/plain' }),
    { times: 1 },
  )
  await index()
    .getByRole('button', { name: /对照查看合成快讯/ })
    .click()
  await page.getByText('暂时无法显示这份资料。').waitFor()
  await page.getByRole('button', { name: '再试一次', exact: true }).click()
  await receipt.waitFor()
  const conversation = page.locator('[data-huohuo-conversation]')
  const originalSession = await conversation.getAttribute('data-huohuo-session')
  assert.ok(originalSession)
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await readyHome()
  await receipt.waitFor({ state: 'detached' })
  assert.notEqual(await conversation.getAttribute('data-huohuo-session'), originalSession)
  await page
    .locator('[data-huohuo-navigation]')
    .getByRole('button', { name: /出处受控回放/ })
    .first()
    .click()
  await index().waitFor()
  assert.equal(await conversation.getAttribute('data-huohuo-session'), originalSession)
  assert.equal(await receipt.count(), 0)
  pass('详情读取失败可重试，切换会话关闭右栏，从最近对话能回到原会话')
  await page.route('**/api/huohuo/answer-evidence?*', (route) => route.fulfill({ status: 503, body: '{}' }))
  await page.reload()
  await history()
  await index().getByRole('button', { name: '重试加载出处' }).waitFor()
  await snapshot('retry')
  await page.unroute('**/api/huohuo/answer-evidence?*')
  await index().getByRole('button', { name: '重试加载出处' }).click()
  await index().getByText('合成快讯：海外市场波动', { exact: true }).waitFor()
  pass('出处失败可见；重试恢复原资料，不重新执行研究')
  await editor.fill('出处回放：第二轮独立引用验收。')
  await editor.press('Enter')
  await page.locator('[data-huohuo-evidence="2"]').waitFor({ timeout: 30000 })
  const second = page.locator('[data-huohuo-evidence="2"]')
  await second.getByText('更新中…').waitFor()
  await second.getByText('更新中…').waitFor({ state: 'hidden', timeout: 30000 })
  const links1 = await page
    .locator('[data-huohuo-evidence="1"] [data-evidence-href]')
    .evaluateAll((es) => es.map((e) => e.dataset.evidenceHref))
  const links2 = await second
    .locator('[data-evidence-href]')
    .evaluateAll((es) => es.map((e) => e.dataset.evidenceHref))
  assert.ok(links1.length && links2.length && links1.every((href) => !links2.includes(href)))
  pass('两轮独立聚合，不串用上一轮查询记录')
  assert.deepEqual(errors, [])
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'; report.error = String(error)
  report.pageErrors = errors
  report.visibleText = (await page.locator('body').innerText()).slice(-4500)
  console.log('ERROR:', error.stack ?? report.error)
  await snapshot('failure')
  process.exitCode = 1
} finally {
  await writeFile(join(out, 'uat-report.json'), JSON.stringify(report, null, 2))
  await browser.close()
}
