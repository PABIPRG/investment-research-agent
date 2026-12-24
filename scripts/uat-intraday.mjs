import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'

export async function verifyIntraday(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.port, runtime.api)
  assert.equal(config.provider, 'huohuo-test')
  const { browser, page, enter, button, errors } = await controlBrowser(out, {
    width: 1400,
    height: 920,
  })
  const report = { synthetic: true, external: false, checks: [], phases: {}, screenshots: [] }
  const pass = (check) => {
    report.checks.push(check)
    console.log(check)
  }
  const card = page.getByRole('list', { name: '委托卡片' }).getByRole('listitem')
  const dialog = page.getByRole('dialog', { name: /委托详情/ })
  const nav = page.locator('[data-huohuo-navigation]')
  const once = page.getByRole('region', { name: '一次性研究记录' })
  const visible = async (node, label) => node.getByText(label, { exact: true }).first().waitFor()
  async function transition(phase, state, title) {
    const response = await fetch('http://127.0.0.1:' + runtime.api + '/fixture/intraday', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + config.user_token, 'content-type': 'application/json' },
      body: JSON.stringify({ phase }),
      redirect: 'error',
    })
    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.state, state)
    report.phases[phase] = {
      state,
      quoteCalls: data.calls,
      statuses: data.statuses,
      prices: data.prices,
      appReminders: data.appReminders,
    }
    await button('刷新记录').click()
    await visible(card, title)
    return data
  }
  async function shot(name, region) {
    assert.ok(await region.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))
    await page.screenshot({ path: join(out, name + '.png') })
    report.screenshots.push(name + '.png')
  }
  async function closeDetails() {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  async function showHistory(ids, screenshot) {
    await card.getByRole('button', { name: '详情' }).click()
    await dialog.getByRole('button', { name: /^研究记录/ }).click()
    await dialog.locator('[id^="execution-"]').first().waitFor()
    for (const id of ids) await dialog.locator('#execution-' + id).waitFor({ state: 'attached' })
    assert.equal(await dialog.locator('[id^="execution-"]').count(), ids.length)
    if (screenshot) await shot(screenshot, dialog)
    await closeDetails()
  }
  async function showOnce() {
    await button('一次性研究').click()
    await once.getByText('合成单次报价查询', { exact: true }).first().waitFor()
    assert.equal(await once.getByRole('row').count(), 2)
    assert.doesNotMatch(await once.innerText(), /盘中检查价格|研究上下文/)
  }
  async function showReminderHistory() {
    await card.getByRole('button', { name: '详情' }).click()
    await dialog.getByRole('button', { name: /^提醒记录/ }).click()
    const reviews = dialog.getByRole('region', { name: '复核与提醒记录' })
    const delivered = reviews.getByText('应用内 · 已送达应用内', { exact: true })
    await delivered.first().waitFor()
    assert.equal(await reviews.getByRole('article').count(), 3)
    assert.equal(await delivered.count(), 1)
    const hit = reviews.getByRole('article').filter({ hasText: '已送达应用内' })
    await hit.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    assert.match(await hit.innerText(), /106\s*元/)
    await delivered.scrollIntoViewIfNeeded()
    await shot('one-reminder', dialog)
    await closeDetails()
  }
  try {
    page.setDefaultTimeout(12000)
    await enter()
    pass('从本次 DSH 认证入口加载首页并刷新')
    await nav.getByText('我的委托', { exact: true }).click()
    await visible(card, '等待开盘')
    assert.equal(await card.count(), 1)
    const night = await transition('night', 'waiting_open', '等待开盘')
    assert.equal(night.ids.length, 0)
    assert.equal(night.calls, 0)
    await card.getByRole('button', { name: '详情' }).click()
    await visible(dialog, '等待开盘')
    await shot('night', dialog)
    await closeDetails()
    pass('夜间委托已保存，卡片和详情显示等待开盘，无报价调用和失败记录')
    await page.reload()
    const arrival = page.locator('[data-huohuo-entry="ready"][data-arrival="true"]')
    await visible(arrival, '等待开盘')
    await shot('home', arrival)
    await nav.getByText('动态', { exact: true }).click()
    await page
      .getByRole('region', { name: '正在跟进' })
      .getByText(/等待开盘/)
      .waitFor()
    pass('动态页显示等待开盘，未将休市当作研究失败')
    await nav.getByText('我的委托', { exact: true }).click()
    await visible(card, '等待开盘')
    const missing = await transition('calendar', 'calendar_unavailable', '暂无法确认交易时段')
    assert.equal(missing.calls, 0)
    await shot('calendar', card)
    const stale = await transition('stale', 'awaiting_quote', '行情待更新')
    assert.deepEqual(stale.statuses, [])
    await card.getByRole('button', { name: '详情' }).click()
    await visible(dialog, '行情待更新')
    await shot('stale', dialog)
    await closeDetails()
    pass('刷新后原委托仍在，日历未知和报价过期分开显示，过期报价未触发研究')
    const open = await transition('open', 'open', '上次核对尚未到价')
    assert.equal(open.calls, stale.calls + 1)
    assert.equal(open.ids.length, 1)
    assert.deepEqual(open.statuses, ['succeeded'])
    assert.deepEqual(open.prices, [102])
    assert.equal(open.appReminders, 0)
    await showHistory(open.ids, 'first-quote')
    const same = await transition('unchanged', 'open', '上次核对尚未到价')
    assert.equal(same.calls, open.calls + 1)
    assert.deepEqual(same.ids, open.ids)
    await showHistory(same.ids)
    pass('首次有效报价只取数一次，只有一条执行、一份证据和一次判断。再次轮询同价不增加记录')
    await showOnce()
    await shot('once', once)
    const filters = once.getByRole('group', { name: '按研究状态筛选' })
    await filters.getByRole('button', { name: '失败', exact: true }).click()
    await once.getByText(/当前筛选条件下没有研究记录/).waitFor()
    assert.equal(await once.getByRole('row').count(), 0)
    await filters.getByRole('button', { name: '已完成', exact: true }).click()
    await visible(once, '合成单次报价查询')
    assert.equal(await once.getByRole('row').count(), 2)
    pass('切换失败和已完成筛选后，独立查询与持续委托仍分开')
    await button('持续跟进').click()
    await showHistory(open.ids)
    pass('有效报价恢复后程序自动核价，单次列表只含手动查询，所有绑定记录仍在委托详情')
    await page.setViewportSize({ width: 390, height: 844 })
    const lunch = await transition('lunch', 'waiting_open', '等待开盘')
    assert.deepEqual(lunch.ids, open.ids)
    assert.equal(lunch.calls, same.calls)
    await shot('lunch-phone', card)
    await card.getByRole('button', { name: '详情' }).click()
    await visible(dialog, '等待开盘')
    await shot('lunch-detail-phone', dialog)
    await closeDetails()
    const afternoon = await transition('afternoon', 'open', '上次核对已达到提醒价')
    assert.equal(afternoon.ids.length, open.ids.length + 1)
    assert.equal(afternoon.calls, lunch.calls + 1)
    assert.deepEqual(afternoon.prices, [102, 106])
    assert.equal(afternoon.appReminders, 1)
    await showHistory(afternoon.ids, 'threshold-phone')
    const reversal = await transition('reversal', 'open', '上次核对尚未到价')
    assert.deepEqual(reversal.prices, [102, 106, 102])
    assert.equal(reversal.appReminders, 1)
    assert.equal(reversal.calls, afternoon.calls + 1)
    assert.ok(afternoon.ids.every((id) => reversal.ids.includes(id)))
    pass(
      '门槛为 105 元，102 涨到 106 后显示已到价并形成一条站内提醒，回落到 102 再次核对且未增加提醒',
    )
    await page.reload()
    await button('打开菜单').click()
    await page.locator('dialog[data-huohuo-menu][open] nav button[title="我的委托"]').click()
    await visible(card, '上次核对尚未到价')
    await showHistory(reversal.ids, 'reversal-phone')
    await showOnce()
    pass('窄屏午休不查行情，下午恢复，刷新后旧记录和新增记录均可查')
    await page.setViewportSize({ width: 1400, height: 1050 })
    await button('持续跟进').click()
    await showReminderHistory()
    pass('提醒记录保留三次核价决定，页面只显示一条已送达应用内的提醒')
    assert.deepEqual(errors, [])
    await writeFile(join(out, 'intraday-uat.json'), JSON.stringify(report, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
}
