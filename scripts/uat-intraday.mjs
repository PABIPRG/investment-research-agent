import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { verifyMandatePresentation } from './uat-mandate-presentation.mjs'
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
  const card = page.getByRole('list', { name: '委托列表' }).getByRole('listitem')
  const dialog = page.getByRole('dialog', { name: /委托详情/ })
  const nav = page.locator('[data-huohuo-navigation]')
  const once = page.getByRole('region', { name: '一次性研究记录' })
  const visible = async (node, label) => node.getByText(label, { exact: true }).first().waitFor()
  async function fixture(phase) {
    const response = await fetch('http://127.0.0.1:' + runtime.api + '/fixture/intraday', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + config.user_token, 'content-type': 'application/json' },
      body: JSON.stringify({ phase }),
      redirect: 'error',
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  async function transition(phase, state, title) {
    const data = await fixture(phase)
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
    await dialog.getByRole('button', { name: /^检查记录/ }).click()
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
    const delivered = reviews.getByText('已送达应用内', { exact: true })
    await delivered.first().waitFor()
    assert.equal(await reviews.getByRole('article').count(), 3)
    assert.equal(await delivered.count(), 1)
    const hit = reviews.getByRole('article').filter({ hasText: '已送达应用内' })
    await hit.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }))
    assert.match(await hit.innerText(), /106\s*元/)
    await delivered.scrollIntoViewIfNeeded()
    await shot('one-reminder', dialog)
    const ask = hit.getByRole('button', { name: '带这条记录问火火' })
    await dialog.getByRole('button', { name: '结束委托', exact: true }).click()
    assert.ok(await ask.isDisabled())
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    assert.ok(await ask.isEnabled())
    await closeDetails()
  }
  try {
    page.setDefaultTimeout(12000)
    await enter()
    pass('从本次 DSH 认证入口加载首页并刷新')
    await nav.getByText('我的委托', { exact: true }).click()
    await visible(card, '等待开盘')
    assert.equal(await card.count(), 1)
    const earlySearch = page.getByRole('searchbox', { name: '搜索委托' })
    await earlySearch.fill('600519')
    await visible(card, '等待开盘')
    await earlySearch.clear()
    pass('首页立即切到委托可按证券代码搜索并清空')
    const night = await transition('night', 'waiting_open', '等待开盘')
    assert.equal(night.ids.length, 0)
    assert.equal(night.calls, 0)
    await card.getByRole('button', { name: '详情' }).click()
    await visible(dialog, '等待开盘')
    await shot('night', dialog)
    await closeDetails()
    pass('夜间委托已保存，列表和详情显示等待开盘，无报价调用和失败记录')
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
    const missing = await transition('calendar', 'calendar_unavailable', '暂时无法查价')
    assert.equal(missing.calls, 0)
    await shot('calendar', card)
    await visible(card, '股价不低于 105 元')
    assert.doesNotMatch(await card.innerText(), /CNY|合成验收|未到价|条件满足时联系/)
    await button('需我处理').click()
    assert.equal(await card.count(), 0, '交易日历缺失不需要用户操作')
    await button('查看全部').click()
    const openRow = card.getByRole('button', { name: /详情$/ })
    await openRow.focus()
    await page.keyboard.press('Enter')
    await visible(dialog, '暂时无法判断是否到价')
    const tabs = dialog.getByRole('navigation', { name: '委托详情分区' })
    assert.deepEqual(await tabs.getByRole('button').allTextContents(), [
      '概览',
      '检查记录',
      '提醒记录',
      '参考资料',
    ])
    await visible(dialog, '股价不低于 105 元')
    await visible(dialog, '交易时段每分钟一次')
    await dialog.getByText(/交易日历暂不可用。确认开市后/).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /CNY|未到价|提醒条件待核对|委托第 1 版/)
    await shot('calendar-overview', dialog)
    await dialog.getByText('查看委托原文与版本').click()
    await dialog.getByText(/【合成验收】盘中检查价格/).waitFor()
    await dialog.getByText('查看委托原文与版本').click()
    for (const [tab, empty] of [
      ['检查记录', '暂无检查记录'],
      ['提醒记录', '暂无提醒记录'],
      ['参考资料', '暂无参考资料'],
    ]) {
      await tabs.getByRole('button', { name: tab, exact: true }).click()
      await visible(dialog, empty)
      if (tab === '参考资料') {
        const details = dialog.locator('details').filter({ hasText: '资料检查记录' })
        await details.locator('summary').click()
        await details
          .getByText('还没有资料检查记录。')
          .or(details.locator('li').first())
          .first()
          .waitFor()
      }
    }
    await tabs.getByRole('button', { name: '概览' }).click()
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 500 })
      await page.emulateMedia({ colorScheme: width === 390 ? 'dark' : 'light' })
      assert.ok(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(
        await dialog
          .locator('[data-detail-body]')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      assert.ok(
        await dialog.locator('footer button').evaluateAll(
          (nodes) =>
            nodes.length === 4 &&
            nodes.every((el) => {
              const r = el.getBoundingClientRect()
              return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
            }),
        ),
      )
      const management = await dialog.getByRole('link', { name: '管理提醒方式' }).boundingBox()
      assert.ok(management && management.width >= 36 && management.height >= 36)
      await shot('calendar-' + width, dialog)
    }
    await page.setViewportSize({ width: 1400, height: 920 })
    await page.emulateMedia({ colorScheme: 'light' })
    await closeDetails()
    assert.ok(await openRow.evaluate((el) => el === document.activeElement))
    pass(
      '日历未知不算用户待办，概览显示正式条件、检查频率和恢复方式，三类空记录与原文、键盘焦点和小屏操作可用',
    )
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
    // Opening revalidates only this mandate. A failed read must not allow stale edits.
    const endpoint = /\/api\/huohuo\/mandate-summary\?id=/
    await page.route(endpoint, (route) =>
      route.fulfill({ status: 503, json: { detail: '受控刷新失败' } }),
    )
    await openRow.click()
    await dialog.getByRole('alert').filter({ hasText: '详情暂未刷新' }).waitFor()
    await visible(dialog, '股价不低于 105 元')
    const action = (name) => dialog.getByRole('button', { name, exact: true })
    for (const name of ['问火火', '修改约定', '暂停委托', '结束委托', '查看或更换']) {
      assert.ok(await action(name).isDisabled(), name)
    }
    await shot('read-error', dialog)
    await page.unroute(endpoint)
    await action('重试').click()
    await dialog.getByRole('alert').waitFor({ state: 'hidden' })
    pass('刷新失败保留条件并锁定操作，在详情中重试后恢复')
    await action('暂停委托').click()
    assert.ok(await action('修改约定').isDisabled())
    assert.ok(await action('结束委托').isDisabled())
    assert.ok(await action('查看或更换').isDisabled())
    await action('确认暂停').click()
    await action('恢复委托').waitFor()
    await closeDetails()
    await page.reload()
    await nav.getByText('我的委托', { exact: true }).click()
    await button('已暂停').click()
    await visible(card, '已暂停')
    await openRow.click()
    await action('恢复委托').click()
    await action('暂停委托').waitFor()
    await action('结束委托').click()
    await action('取消').click()
    assert.ok(await action('暂停委托').isEnabled())
    await closeDetails()
    await button('已启用').click()
    await openRow.waitFor()
    pass('暂停和恢复使用原委托，刷新保留状态，确认时禁止混合操作，取消结束仍可查看')
    await verifyMandatePresentation({ page, card, dialog, button, shot, closeDetails })
    pass('慢请求完成前能读卡片、不能修改，关掉后请求取消，下一项不受旧错误影响')
    pass(
      '合成只读混合列表保留四位价格、研究报告期与日程，待办排序和跟进方式联动，明暗主题无横向溢出',
    )
    const { threshold } = await fixture('search')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.reload()
    await nav.getByText('我的委托', { exact: true }).click()
    await page.getByText('51 项委托', { exact: true }).waitFor()
    const search = page.getByRole('searchbox', { name: '搜索委托' })
    await search.fill('600519')
    assert.equal(await card.count(), 51)
    const last = card.last().getByRole('button', { name: /详情$/ })
    for (const [width, height] of [
      [1400, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height })
      await last.scrollIntoViewIfNeeded()
      await last.focus()
      await page.keyboard.press('Enter')
      await dialog.waitFor()
      await closeDetails()
      assert.ok(await last.evaluate((el) => el === document.activeElement))
      assert.ok(
        await card.last().evaluate((el) => {
          const { top, bottom } = el.getBoundingClientRect()
          return top < innerHeight && bottom > 0 && el.scrollWidth <= el.clientWidth + 1
        }),
      )
    }
    pass('长列表在宽屏和窄屏都能滚到末项、按回车看详情并在关闭后回到原焦点')
    await page.setViewportSize({ width: 1400, height: 900 })
    await search.scrollIntoViewIfNeeded()
    const query = '600519 ' + threshold + '元'
    await search.fill(query)
    assert.equal(await card.count(), 1)
    const condition = '股价不低于 ' + threshold + ' 元'
    await visible(card, condition)
    const reads = []
    const recordRead = (request) => {
      const path = new URL(request.url()).pathname
      if (/\/mandate-(summary|summaries)$/.test(path)) reads.push(path.split('/').pop())
    }
    page.on('request', recordRead)
    const single = page.waitForResponse((response) => endpoint.test(response.url()))
    await openRow.click()
    await visible(dialog, condition)
    assert.equal((await single).status(), 200)
    await closeDetails()
    await visible(card, condition)
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    )
    page.off('request', recordRead)
    assert.deepEqual(reads, ['mandate-summary'])
    pass('打开详情只读选中的一项，关闭保留列表，均不重新读取两页摘要')
    pass('同一证券的 51 项约定全部可查，叠加条件能打开第二页唯一命中的详情')
    const more = /\/api\/huohuo\/mandate-summaries\?after=/
    await page.route(more, (route) => route.fulfill({ status: 503, json: {} }))
    await button('刷新记录').click()
    const warning = page.getByRole('alert').filter({ hasText: '委托记录' })
    await warning.waitFor()
    await visible(card, condition)
    assert.equal(await search.inputValue(), query)
    await page.unroute(more)
    await button('再试一次').click()
    await warning.waitFor({ state: 'hidden' })
    await visible(card, condition)
    assert.equal(await search.inputValue(), query)
    await shot('search-after-retry', page.getByRole('region', { name: '持续跟进', exact: true }))
    pass('第二页刷新失败时保留上次完整搜索结果，重试成功后搜索词和对应条件仍在')
    assert.deepEqual(errors, [])
    await writeFile(join(out, 'intraday-uat.json'), JSON.stringify(report, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
}
