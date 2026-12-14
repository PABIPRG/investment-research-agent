// Run against the controlled --serve --strategy instance. No credentials or notifications are sent.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const out = process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/skills-smoke'
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
assert.equal(runtime.model, 'controlled')
assert.equal(runtime.provider, 'synthetic')
const origin = new URL(runtime.launchUrl).origin
assert.equal(origin, 'http://127.0.0.1:' + runtime.web)
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({ executablePath: process.env.HUOHUO_BROWSER_PATH })
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1280, height: 800 } })
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
const dialogs = page.locator('dialog[open]')
const top = dialogs.last()
const button = (name, root = page) => root.getByRole('button', { name, exact: true })
const close = async () => {
  const layer = await top.elementHandle()
  await page.keyboard.press('Escape')
  await layer.waitForElementState('hidden')
}
const devices = Array.from({ length: 8 }, (_, i) => ({
  id: 'device-' + i,
  label: '测试浏览器 ' + i,
  origin,
  status: 'active',
  endpoint_hash: 'test-' + i,
}))
let cancels = 0
let hideDerivedStrategy = false
let shortenTrend = false
await page.route('**/*', async (route) => {
  const request = route.request()
  const url = new URL(request.url())
  if (url.origin !== origin) return route.abort()
  if (!url.pathname.startsWith('/api/huohuo/')) return route.continue()
  const path = url.pathname.slice('/api/huohuo/'.length)
  const json = (data) => route.fulfill({ json: data })
  if (request.method() === 'GET') {
    if (path === 'strategies') {
      const data = await (await route.fetch()).json()
      if (hideDerivedStrategy)
        data.strategies = data.strategies.filter((s) => s.name !== '白酒动量衍生')
      if (shortenTrend) {
        for (const shadow of Object.values(data.strategy_shadow))
          shadow.history = shadow.history?.slice(-2)
      }
      // Expose manual actions without changing the instance's background plan.
      return json({ ...data, automation: { ...data.automation, enabled: false } })
    }
    if (path === 'notification-config')
      return json({
        enabled: true,
        revision: 1,
        channels: ['app', 'webpush'],
        timezone: 'Asia/Shanghai',
        quiet_hours: null,
        external: { webpush: { configured: true, device_count: devices.length } },
      })
    if (path === 'webpush') return json({ devices, enabled: true, public_key: null })
    if (path === 'notifications' || path === 'notification-tests') return json({ items: [] })
    return route.continue()
  }
  const command = request.postDataJSON()
  if (path === 'strategy-command' && command.operation === 'prepare')
    return json({ summary: '仅预览', preview_id: 'preview', request_key: command.request_key })
  if (path === 'notification-test-command') {
    if (command.operation === 'prepare')
      return json({
        test_id: 'test',
        channel: 'webpush',
        status: 'prepared',
        target_summary: command.subscription_id,
      })
    if (command.operation === 'cancel') {
      if (++cancels === 1)
        return route.fulfill({ status: 503, json: { detail: '取消失败，请重试' } })
      return json({ status: 'cancelled' })
    }
  }
  errors.push('Unexpected write to ' + path)
  return route.abort()
})

// The same element must survive the round trip. Recreating a visually identical
// parent silently resets disclosures, focus and scroll.
async function openChild(trigger, title) {
  await trigger.scrollIntoViewIfNeeded()
  const original = await trigger.elementHandle()
  const before = await original.evaluate((el) => el.closest('[data-detail-body]')?.scrollTop)
  await trigger.click()
  await page.locator('dialog[open]').getByRole('heading', { name: title, exact: true }).waitFor()
  assert.ok(await original.evaluate((el) => el.isConnected), title)
  return async () => {
    assert.ok(
      await original.evaluate((el) => el.isConnected && el === document.activeElement),
      title,
    )
    assert.equal(
      await original.evaluate((el) => el.closest('[data-detail-body]')?.scrollTop),
      before,
      title,
    )
  }
}

async function checkStrategies() {
  await button('验证与演进').click()
  const open = async (name) => {
    await button(name, page.locator('section[aria-label="我的策略"]')).click()
    await top.getByRole('heading', { name, exact: true }).waitFor()
  }
  await open('白酒动量衍生')
  const back = await openChild(button('白酒动量升级', top), '白酒动量升级')
  const closeThird = await openChild(button('评估策略', top), '评估策略')
  await close()
  await closeThird()
  await button('返回白酒动量衍生', top).click()
  await back()
  await close()

  for (const [name, action] of [
    ['白酒动量候选', '运行回测'],
    ['银行动量跟踪', '更新模拟跟踪'],
    ['银行中期动量', '评估策略'],
  ]) {
    await open(name)
    const restored = await openChild(button(action, top), action)
    if (action === '运行回测') {
      await top.locator('button[aria-haspopup="dialog"]').first().click()
      await top.getByRole('dialog', { name: '选择日期' }).waitFor()
      await page.keyboard.press('Escape')
      await top.getByRole('dialog', { name: '选择日期' }).waitFor({ state: 'hidden' })
      assert.equal(await dialogs.count(), 2)
    }
    await close()
    await restored()
    await close()
  }
  await open('银行动量跟踪')
  await button('策略规则', top).click()
  await top.locator('[data-backtest-report] summary').first().click()
  await button('更多操作', top).click()
  for (const action of [
    '运行回测',
    '更新模拟跟踪',
    '评估策略',
    '跟踪设置',
    '停止验证',
    '删除策略',
  ]) {
    const restored = await openChild(button(action, top), action)
    await top.locator('header button').first().click()
    await restored()
    assert.equal(await top.locator('[data-backtest-report][open]').count(), 1)
  }
  await close()
  await open('白酒动量评估')
  await button('进化历史', top).click()
  await top.locator('summary').filter({ hasText: '跟踪依据' }).click()
  const restored = await openChild(button('查看并确认应用', top), '应用预案')
  await button('暂不执行', top).click()
  await restored()
  assert.equal(
    await top.locator('details[open] summary').filter({ hasText: '跟踪依据' }).count(),
    1,
  )
  await close()
  await open('白酒动量升级')
  const chart = top.locator('figure svg')
  await chart.scrollIntoViewIfNeeded()
  const box = await chart.boundingBox()
  await page.mouse.move(box.x + box.width - 15, box.y + box.height / 2)
  const caption = top.locator('figure figcaption')
  await chart.locator('circle').waitFor()
  const hovered = await caption.textContent()
  assert.ok((await top.locator('figure tbody tr').count()) > 2)
  shortenTrend = true
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(
    () => document.querySelectorAll('dialog[open] figure tbody tr').length === 2,
  )
  assert.equal(await caption.textContent(), hovered, '轨迹缩短后保留仍在记录中的悬停日期')
  await button('白酒动量衍生', top).click()
  await button('运行回测', top).click()
  await button('预览回测范围', top).waitFor()
  // Simulate a refresh removing the open strategy and its button in the parent.
  hideDerivedStrategy = true
  await close()
  await page.locator('dialog[aria-label="白酒动量衍生"]').waitFor({ state: 'detached' })
  assert.equal(await dialogs.count(), 1)
  assert.ok(await button('关闭白酒动量升级', top).evaluate((el) => el === document.activeElement))
  await close()
  console.log('通过：关联策略、三层弹窗、数据更新、日期选择和十个策略操作入口')
}

async function checkSources() {
  await button('设置').click()
  const settings = page.locator('[role="dialog"][aria-modal="true"]').first()
  await button('资料源', settings).click()
  const provider = settings
    .getByRole('listitem')
    .filter({ hasText: '尚未配置凭据，启用前需先填写。' })
    .filter({ has: button('配置凭据') })
    .first()
  for (const [entry, title] of [
    [button('配置凭据', provider), /^配置凭据/],
    [button('启用', provider), /^配置凭据/],
    [button(/添加自定义/, settings), '添加自定义 HTTP 数据源'],
  ]) {
    for (const escape of [true, false]) {
      const restored = await openChild(entry, title)
      if (escape) await close()
      else await top.locator('header button').first().click()
      await restored()
      assert.ok(await settings.isVisible())
    }
  }
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  console.log('通过：资料源三个入口按 Esc 和点击关闭都只退出一层')
}

async function checkPush() {
  await button('提醒方式').click()
  await button('配置浏览器推送').click()
  const test = button('测试此设备', top).last()
  await test.scrollIntoViewIfNeeded()
  assert.ok(await top.locator('[data-detail-body]').evaluate((el) => el.scrollTop > 0))
  const restored = await openChild(test, '测试浏览器推送提醒')
  await button('取消', top).click()
  await top.getByText('取消失败，请重试').waitFor()
  assert.equal(await dialogs.count(), 2)
  await close()
  await top.getByRole('button', { name: '刷新状态' }).waitFor()
  await restored()
  assert.equal(cancels, 2)
  await close()
  console.log('通过：取消推送测试失败后可重试，返回原设备和滚动位置')
}

try {
  await page.goto(runtime.launchUrl)
  await page.locator('#huohuo-boot').waitFor({ state: 'hidden', timeout: 60000 })
  if (await button('继续').isVisible()) await button('继续').click()
  await checkStrategies()
  await checkSources()
  await checkPush()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
