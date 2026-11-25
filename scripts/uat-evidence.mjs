// smoke-skills --serve --evidence: actual DSH UI + isolated synthetic evidence ledger.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/evidence-uat')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({ headless: true, channel: 'chrome' })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
const errors = []
page.on('pageerror', e => { errors.push(e.message); console.log('pageerror:',e.message) })
const report = { status: 'not-tested', model: 'controlled', source: 'synthetic', checks: [] }
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed:', name) }
const index = () => page.locator('[data-huohuo-evidence]')
const cited = () => page.locator('a.huohuo-citation:visible')
async function snapshot(name) { await page.screenshot({ path: join(out, name + '.png') }) }
async function history() {
  await page.locator('[contenteditable="true"]').first().waitFor()
  await page.waitForTimeout(1000) // Let the native startup/session binding settle after reload.
  await page.getByRole('button', { name: '历史对话', exact: true }).click()
  await page.getByRole('dialog', { name: '历史对话' }).locator('li button').filter({ hasText: '出处受控回放' }).first().click()
  await index().waitFor({ timeout: 30000 })
}
try {
  await page.goto(runtime.launchUrl)
  await page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] button')].some(e => e.textContent === '继续') || [...document.querySelectorAll('[contenteditable="true"]')].some(e => e.getBoundingClientRect().height > 0 && !e.closest('[inert]')))
  const intro = page.getByRole('button', { name: '继续', exact: true })
  if (await intro.isVisible()) await intro.click()
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.fill('出处回放：请比较市场概况和海外市场波动，明确合成。')
  await editor.press('Enter')
  await index().getByText('随查询更新').waitFor({ timeout: 30000 })
  assert.equal(await index().count(), 1)
  assert.equal(await page.getByText('查看当次数据出处', { exact: true }).count(), 0)
  assert.equal(await page.getByText('正在读取资料', { exact: true }).count(), 0)
  await cited().first().waitFor()
  await snapshot('running')
  await cited().first().click()
  await page.waitForFunction(() => document.activeElement?.hasAttribute('data-evidence-href'))
  pass('认证进入真实产品；运行中一个出处区逐步更新、脚注可定位，工具详情不重复铺列表')
  await page.locator('[data-chat-flow-kind="turn-tail"] [data-huohuo-evidence]').waitFor({ timeout: 60000 })
  await index().getByText('合成快讯：海外市场波动', { exact: true }).waitFor()
  assert.equal(await index().count(), 1)
  assert.equal(await page.locator('[data-chat-flow-kind="huohuo-evidence-index"]').count(), 0)
  assert.equal(await cited().count(), 3)
  assert.deepEqual(await cited().evaluateAll(es => es.map(e => e.dataset.hhCitation)), ['[1]', '[2]', '[2]'])
  const summary = index().locator('summary')
  assert.match(await summary.innerText(), /另查 1 份资料/)
  assert.equal(await index().locator('details').getAttribute('open'), null)
  await summary.click()
  await index().getByRole('link', { name: '板块排行', exact: true }).waitFor()
  await summary.click()
  pass('完成后原生尾部展示同一索引；重复引用去重，未引用查询独立折叠')
  const fork = page.locator('[data-chat-flow-kind="turn-tail"]').getByRole('button', { name: /分支/ })
  assert.equal(await fork.isEnabled(), true)
  pass('原生消息分支仍可操作，显示投影不成为额外消息')
  const popups = []
  context.on('page', popup => popups.push(popup))
  await cited().nth(1).click()
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('合成快讯：海外市场波动'))
  assert.equal(popups.length, 0)
  await page.waitForFunction(() => { const r = document.activeElement?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom < innerHeight })
  await snapshot('desktop-focused')
  await cited().nth(2).focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('合成快讯：海外市场波动'))
  pass('鼠标与键盘脚注均滚动并聚焦对应出处，不新开详情页')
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
      assert.ok(await index().evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 }))
      await page.waitForTimeout(450) // Capture the settled native smooth scroll, not its first frame.
      const contrast = await index().getByRole('link', { name: '合成快讯：海外市场波动', exact: true }).evaluate(el => {
        const luminance = value => { const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }); return rgb.reduce((n, v, i) => n + v * [0.2126, 0.7152, 0.0722][i], 0) }
        const a = luminance(getComputedStyle(el).color), b = luminance(getComputedStyle(el.closest('li')).backgroundColor); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
      })
      assert.ok(contrast >= 4.5, `出处聚焦链接对比度不足：${contrast}`)
      await snapshot(`${width}-${colorScheme}`)
    }
  }
  pass('1440px / 390px 明暗模式无横向溢出，引用定位可用')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.emulateMedia({ colorScheme: 'light' })
  await page.reload(); await history()
  assert.deepEqual(await cited().evaluateAll(es => es.map(e => e.dataset.hhCitation)), ['[1]', '[2]', '[2]'])
  await cited().nth(1).click()
  await page.waitForFunction(() => document.activeElement?.textContent?.includes('合成快讯：海外市场波动'))
  pass('刷新重访后从持久事件恢复相同索引与跳转')
  await page.route('**/api/huohuo/answer-evidence?*', route => route.fulfill({ status: 503, body: '{}' }))
  await page.reload(); await history()
  await index().getByRole('button', { name: '重试加载出处' }).waitFor()
  await snapshot('retry')
  await page.unroute('**/api/huohuo/answer-evidence?*')
  await index().getByRole('button', { name: '重试加载出处' }).click()
  await index().getByText('合成快讯：海外市场波动', { exact: true }).waitFor()
  pass('出处失败可见；重试恢复原资料，不重新执行研究')
  await editor.fill('出处回放：第二轮独立引用验收。'); await editor.press('Enter')
  await page.locator('[data-huohuo-evidence="2"]').waitFor({ timeout: 30000 })
  const second = page.locator('[data-huohuo-evidence="2"]')
  await second.getByText('随查询更新').waitFor()
  await second.getByText('随查询更新').waitFor({ state: 'hidden', timeout: 30000 })
  const links1 = await page.locator('[data-huohuo-evidence="1"] [data-evidence-href]').evaluateAll(es => es.map(e => e.dataset.evidenceHref))
  const links2 = await second.locator('[data-evidence-href]').evaluateAll(es => es.map(e => e.dataset.evidenceHref))
  assert.ok(links1.length && links2.length && links1.every(href => !links2.includes(href)))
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
