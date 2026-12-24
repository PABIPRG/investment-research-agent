// 使用本任务 smoke-skills --serve --business --activity 创建的合成实例；零外发。
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'

const out = resolve(process.env.HUOHUO_SMOKE_OUT || 'artifacts/notification-recovery-uat')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
assert.equal(runtime.model, 'controlled')
assert.equal(runtime.provider, 'synthetic')
assert.ok(runtime.instance.startsWith(out + '/instances/'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT || 'playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const origin = new URL(runtime.launchUrl).origin
const token = new URL(runtime.launchUrl).searchParams.get('token')
const entry = origin + '/huohuo/open'
const report = { status: 'not-tested', environment: '本地真实 DSH + Chrome，合成 API/SQLite，无外发', checks: [], screenshots: [] }
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed: ' + name) }
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
const page = await context.newPage()
page.setDefaultTimeout(20000)
const activity = async () => {
  await page.getByRole('heading', { name: '动态', exact: true }).waitFor()
  await page.getByRole('region', { name: '最新变化', exact: true }).waitFor()
  assert.equal(new URL(page.url()).hash, '#huohuo-view=activity')
  assert.equal(new URL(page.url()).search, '')
}
try {
  // 启动后的首次验收必须使用当前进程完整认证入口。
  await page.goto(runtime.launchUrl)
  await page.locator('[data-huohuo-navigation]').waitFor()
  await page.reload()
  await page.locator('[data-huohuo-navigation]').waitFor()
  pass('当前启动认证入口进入真实首页并刷新')

  await page.goto(entry)
  await page.getByRole('heading', { name: '无法打开这条提醒' }).waitFor()
  await page.getByRole('link', { name: '前往动态', exact: true }).click()
  await activity()
  await page.reload()
  await activity()
  pass('已登录：缺失定位的入口可点击进入真实动态，刷新后仍在动态')

  await page.goto(entry + '#next=https://invalid.example&token=discard-me')
  await page.getByRole('link', { name: '返回火火首页', exact: true }).click()
  await page.locator('[data-huohuo-navigation]').waitFor()
  assert.equal(new URL(page.url()).hash, '#huohuo-view=chat')
  assert.equal(new URL(page.url()).search, '')
  assert.equal(await page.getByRole('heading', { name: '动态', exact: true }).isVisible(), false)
  pass('已登录：非法坐标可返回首页，丢弃未知跳转及凭据参数')

  await context.clearCookies()
  for (const hash of ['', '#next=https://invalid.example', '#huohuo-view=mandates&mandate=broken']) {
    await page.goto(entry + hash)
    await page.getByRole('heading', { name: '无法打开这条提醒' }).waitFor()
    for (const [label, view] of [['前往动态', 'activity'], ['返回火火首页', 'chat']]) {
      const link = page.getByRole('link', { name: label, exact: true })
      assert.equal(await link.isVisible(), true)
      assert.equal(await link.getAttribute('href'), '/huohuo/open#huohuo-view=' + view)
    }
    assert.equal(await page.locator('#auth').isVisible(), false)
    assert.equal(await page.locator('#copy').isVisible(), false)
    assert.equal(new URL(page.url()).origin, origin)
  }
  assert.equal((await context.request.get(origin + '/api/huohuo/environment')).status(), 401)
  assert.equal((await context.cookies()).length, 0)
  pass('缺失、非法及损坏坐标均有两个恢复入口；不跳外站、不签发凭据')

  for (const colorScheme of ['light', 'dark']) for (const width of [1440, 390]) {
    await page.emulateMedia({ colorScheme })
    await page.setViewportSize({ width, height: 900 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    for (const name of ['前往动态', '返回火火首页']) {
      const box = await page.getByRole('link', { name, exact: true }).boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.height >= 44)
    }
    const file = `recovery-${width}-${colorScheme}.png`
    await page.screenshot({ path: join(out, file), fullPage: true })
    report.screenshots.push(file)
  }
  await page.reload()
  await page.getByRole('link', { name: '前往动态', exact: true }).waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.getByRole('link', { name: '前往动态', exact: true }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Tab')
  assert.equal(await page.getByRole('link', { name: '返回火火首页', exact: true }).evaluate(el => el === document.activeElement), true)
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: '复制动态入口', exact: true }).waitFor()
  assert.equal(await page.locator('#recovery').isVisible(), false)
  pass('桌面/390px、明暗主题无溢出，按钮至少44px，键盘可选择并打开动态入口')

  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
  await page.getByRole('button', { name: '复制动态入口', exact: true }).click()
  await page.getByText('链接已复制，请到常用浏览器粘贴打开。', { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), entry + '#huohuo-view=activity')
  await page.route('**/api/huohuo/environment', route => route.abort('internetdisconnected'))
  await page.getByRole('button', { name: '重新检查登录状态', exact: true }).click()
  await page.getByText('暂时无法连接火火，请检查网络后重试。', { exact: true }).waitFor()
  await page.unroute('**/api/huohuo/environment')
  await page.getByRole('button', { name: '重新检查登录状态', exact: true }).click()
  await page.locator('#login-help').waitFor()
  await page.getByText('常用浏览器也未登录？', { exact: true }).click()
  await page.getByLabel('已有登录链接', { exact: true }).fill('fixture-only-invalid-credential')
  await page.getByRole('button', { name: '登录并查看动态', exact: true }).click()
  await page.getByText(/认证未通过，凭据可能已失效/).waitFor()
  await page.getByLabel('已有登录链接', { exact: true }).fill(runtime.launchUrl)
  await page.getByRole('button', { name: '登录并查看动态', exact: true }).click()
  await activity()
  await page.reload()
  await activity()
  assert.ok(!JSON.stringify(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).includes(token))
  pass('未登录：动态入口文案/复制准确；断网和错误凭据可重试，真实认证后进入动态并可刷新')

  await context.clearCookies()
  await page.goto(entry)
  await page.getByRole('link', { name: '返回火火首页', exact: true }).click()
  await page.getByRole('button', { name: '复制火火入口', exact: true }).waitFor()
  await page.getByText('常用浏览器也未登录？', { exact: true }).click()
  await page.getByLabel('已有登录链接', { exact: true }).fill(runtime.launchUrl)
  await page.getByRole('button', { name: '登录并打开火火', exact: true }).click()
  await page.locator('[data-huohuo-navigation]').waitFor()
  assert.equal(new URL(page.url()).hash, '#huohuo-view=chat')
  pass('未登录：返回首页同样可通过现有认证继续，目的地文案准确')

  const response = await fetch(`http://127.0.0.1:${runtime.api}/notifications/attention`, { headers: { Authorization: `Bearer ${config.user_token}` } })
  const row = (await response.json()).items.find(item => item.execution_id)
  assert.ok(row)
  const hash = '#' + new URLSearchParams({ 'huohuo-view': 'mandates', mandate: row.mandate_id, execution: row.execution_id, attention: row.id })
  await context.clearCookies()
  await page.goto(entry + hash)
  await page.getByRole('button', { name: '复制这次提醒的链接', exact: true }).waitFor()
  await page.getByText('常用浏览器也未登录？', { exact: true }).click()
  await page.getByLabel('已有登录链接', { exact: true }).fill(runtime.launchUrl)
  await page.getByRole('button', { name: '登录并查看提醒', exact: true }).click()
  await page.locator(`[id="execution-${row.execution_id}"]`).waitFor()
  assert.equal(new URL(page.url()).hash, hash)
  pass('有效提醒保留原登录文案与精确执行定位，未被恢复入口替换')
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = String(error).replaceAll(token, '[redacted]')
  console.error(report.error)
  await writeFile(join(out, 'recovery-failed-dom.txt'), (await page.locator('body').innerText()).replaceAll(token, '[redacted]'))
  process.exitCode = 1
} finally {
  await writeFile(join(out, 'recovery-uat-report.json'), JSON.stringify(report, null, 2))
  await browser.close()
}
