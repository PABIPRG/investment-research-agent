// npm run verify:strategies 首次创建策略，再重启同一份临时实例检查持久化。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { controlBrowser, setPageScale } from './uat-dsh-browser.mjs'

const out = process.env.HUOHUO_SMOKE_OUT
const { browser, page, button, errors, enter } = await controlBrowser(out, {
  width: 1440,
  height: 960,
})
const dlg = page.locator('dialog[open]').last()
const body = dlg.locator('[data-detail-body]')
const act = (name) => dlg.getByRole('button', { name, exact: true })
const tab = (name) => dlg.getByRole('tab', { name, exact: true })
const pass = (text) => console.log('通过', text)
const stock = '影石创新 · 量价观察'
const board = '光伏 · 当前名单'
const past = '光伏 · 历史名单'
const title = (value) => button(value).first()
const box = dlg.getByPlaceholder(/光伏板块/)
const picker = dlg.getByLabel('证券名称或代码', { exact: true })
const commission = dlg.getByRole('spinbutton', { name: '佣金' })
const scroll = (target) => target.evaluate((el) => el.scrollIntoView({ block: 'center' }))
page.setDefaultTimeout(8000)
async function shot(name) {
  await page.waitForTimeout(320)
  await page.screenshot({ path: join(out, 'strategy-' + name + '.png') })
  if (await body.isVisible()) {
    const bounds = await body.evaluate((el) => [
      el.scrollWidth,
      el.clientWidth,
      el.closest('dialog').getBoundingClientRect().right,
    ])
    assert.ok(
      bounds[0] <= bounds[1] + 1 && bounds[2] <= page.viewportSize().width + 1,
      name + ' ' + bounds,
    )
  }
}
async function create(name, first = false) {
  await title(first ? '建立第一项策略' : '新增策略').click()
  await dlg.getByLabel('策略名称').fill(name)
  await dlg.getByRole('combobox', { name: /验证规则/ }).click()
  await dlg.getByRole('option', { name: '组合条件' }).click()
  await dlg.getByLabel('研究假设').fill('观察放量后是否继续上涨，核对每次模拟买卖的费用。')
  await commission.fill('2.5')
  await dlg.getByRole('spinbutton', { name: '滑点' }).fill('1')
  await dlg.getByRole('spinbutton', { name: '卖出税' }).fill('5')
}
async function preview() {
  await act('预览策略').click()
  await act('确认执行').waitFor()
  const summary = await dlg.innerText()
  assert.match(summary, /佣金 2.5 基点/)
  assert.match(summary, /变化率 > 100%/)
  assert.doesNotMatch(summary, /signal_1|target_return|exit_floor/)
  return summary
}
async function save(name) {
  await act('确认执行').click()
  await title(name).waitFor()
  await dlg.waitFor({ state: 'hidden' })
}
async function verifyMenu(name, backtest, canConfirmStart) {
  await title(name).click()
  await act('更多操作').click()
  const menu = dlg.locator('[data-menu-panel]:visible')
  const test = menu.getByRole('button', { name: '运行回测' })
  assert.equal(await test.isEnabled(), backtest)
  assert.ok(await menu.getByRole('button', { name: '评估策略' }).isDisabled())
  assert.equal(await menu.getByRole('button', { name: '跟踪设置' }).count(), name === past ? 0 : 1)
  const shadow = menu.getByRole('button', { name: /确认模拟起点|更新模拟跟踪/ })
  assert.equal(await shadow.isEnabled(), canConfirmStart)
  if (canConfirmStart) assert.equal(await shadow.innerText(), '确认模拟起点')
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await dlg.waitFor()
}
async function run(name, history = false) {
  await verifyMenu(name, true, false)
  await act('运行回测').first().click()
  if (!history) {
    const shortcut = dlg.getByRole('button', { name: /^从 \d{4}-\d{2}-\d{2} 开始$/ })
    const start = dlg.locator('input[name=start]')
    const end = await dlg.locator('input[name=end]').inputValue()
    const first = (await shortcut.innerText()).split(' ')[1]
    assert.ok(first >= '2020-01-02' && Date.parse(end) - Date.parse(first) > 1095 * 86400000)
    await shortcut.click()
    assert.equal(await start.inputValue(), first)
    await page.setViewportSize({ width: 390, height: 844 })
    await shot('minute-dates-mobile')
    await page.setViewportSize({ width: 1440, height: 960 })
    await dlg.getByText(first, { exact: true }).click()
    const picker = page.getByRole('dialog', { name: '选择日期', exact: true })
    for (let i = 0; i < 2; i++) await picker.getByRole('button', { name: '上一年' }).click()
    await picker.getByRole('button', { name: '1', exact: true }).click()
    await act('预览回测范围').click()
    await dlg.getByText(/最长 7 年，不能包含未来日期/).waitFor()
    assert.equal(await dlg.locator('input[name=end]').inputValue(), end)
    await shortcut.click()
    assert.equal(await start.inputValue(), first)
    pass('七年上限拦截超窗请求，保留结束日并可恢复到分钟行情起点')
  }
  await act('预览回测范围').click()
  await act('开始回测').waitFor()
  const review = await dlg.innerText()
  assert.match(review, /佣金 2.5 基点、滑点 1 基点，卖出另计税费 5 基点/)
  assert.doesNotMatch(review, /不扣除交易费用/)
  if (history) assert.match(review, /仅用于回测/)
  await shot(history ? 'history-costs' : 'minute-costs')
  await act('开始回测').click()
  if (!history) await dlg.getByRole('status').filter({ hasText: '正在回测' }).waitFor()
  await page.getByText(/回测完成。打开「策略规则」/).last().waitFor({ timeout: 45000 })
  await act('策略规则').click()
  await dlg.getByText('模拟交易是怎么算的').click()
  assert.doesNotMatch(await dlg.innerText(), /没有扣除交易费用|下个交易日的开盘价/)
  await dlg
    .getByText(/回测结果 ·/)
    .last()
    .click()
  await dlg.getByText('后段（样本外）', { exact: true }).last().waitFor()
  await scroll(dlg.getByText('后段（样本外）', { exact: true }).last())
  const samples = dlg.locator('[data-records=samples] tbody tr')
  assert.equal(await samples.count(), 2)
  for (const row of await samples.all()) assert.match(await row.innerText(), /[1-9]\d* 笔/)
  const rolling = dlg.locator('[data-backtest-report] [data-rolling-oos]')
  await rolling.locator('summary').click()
  assert.match(await rolling.innerText(), /每段从空仓开始/)
  await shot(history ? 'history-report' : 'minute-report')
  await page.keyboard.press('Escape')
  await dlg.waitFor({ state: 'hidden' })
  pass(name + ' 核实费用、提交并打开样本外报告')
}
async function verifyZoom() {
  const session = await page.context().newCDPSession(page)
  const rationale = dlg.getByLabel('研究假设')
  try {
    await rationale.click()
    await setPageScale(page, session, 1.5)
    const visible = await rationale.evaluate((field) => {
      const form = field.closest('form')
      const footer = form.querySelector('[data-sticky-actions]')
      const input = field.getBoundingClientRect()
      const button = footer.querySelector('button').getBoundingClientRect()
      const viewport = window.visualViewport
      return (
        input.top >= form.closest('[data-detail-body]').getBoundingClientRect().top &&
        input.bottom <= footer.getBoundingClientRect().top &&
        button.bottom <= viewport.height + viewport.offsetTop &&
        document.elementFromPoint(input.left + 5, input.bottom - 5) === field
      )
    })
    assert.ok(visible, '放大时研究假设和预览按钮都应可见')
    await shot('composed-zoom')
    pass('组合表单放大 150% 后，研究假设下沿不被预览按钮遮挡')
  } finally {
    await session.send('Emulation.resetPageScaleFactor')
    await session.detach()
  }
}
async function current() {
  await create(board, true)
  await tab('按板块').click()
  assert.equal(await picker.count(), 0)
  await box.fill('光伏板块')
  await body.evaluate((el) => (el.scrollTop = 0))
  await shot('board-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await shot('board-mobile')
  await verifyZoom()
  await body.evaluate((el) => (el.scrollTop = 0))
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
  await shot('board-dark')
  await page.setViewportSize({ width: 320, height: 568 })
  await dlg.getByText('当前名单', { exact: true }).click()
  const calendar = page.getByRole('dialog', { name: '选择日期', exact: true })
  await calendar.waitFor()
  await shot('calendar-dark')
  await page.keyboard.press('Escape')
  await calendar.waitFor({ state: 'hidden' })
  await box.waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await page.waitForFunction(() => !document.body.hasAttribute('data-ds-dark-theme'))
  await page.setViewportSize({ width: 390, height: 844 })
  pass('窄屏和深色模式能弹出日期选择，Escape 只关闭日历')
  await tab('按股票').click()
  assert.equal(await box.count(), 0)
  await picker.fill('688775')
  await dlg.getByRole('option').filter({ hasText: '影石创新' }).first().click()
  await tab('按板块').click()
  assert.equal(await box.inputValue(), '光伏板块')
  assert.equal(await picker.count(), 0)
  await tab('按股票').click()
  await act('移除影石创新').waitFor()
  await tab('按板块').click()
  pass('切换范围保留两份草稿，仅显示当前选中的输入')
  const summary = await preview()
  assert.match(summary, /深证光伏.*纳入 2 只/)
  assert.doesNotMatch(summary, /影石创新/)
  assert.match(summary, /不能回测过去/)
  assert.match(summary, /推荐资料源/)
  assert.doesNotMatch(summary, /确认来源后仍需回测/)
  await shot('board-review')
  const visible = (locator) =>
    locator.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.bottom - 3))
    })
  for (const label of ['确认执行', '返回修改', '暂不执行'])
    assert.ok(await visible(act(label)), label)
  await dlg.getByText('查看完整操作说明').click()
  await body.evaluate((el) => (el.scrollTop = el.scrollHeight))
  const end = dlg.locator('details[open] p').last()
  assert.ok(await visible(end), '操作栏不能遮住最后一行说明')
  await shot('review-end')
  pass('确认、返回和取消按钮完整可点击，正文末尾可滚动到操作栏上方')
  await act('返回修改').click()
  assert.equal(await commission.inputValue(), '2.5')
  assert.equal(await box.inputValue(), '光伏板块')
  await preview()
  await save(board)
  await page.setViewportSize({ width: 1440, height: 960 })
  await verifyMenu(board, false, true)
  assert.doesNotMatch(await dlg.innerText(), /先完成回测|先用历史行情/)
  await shot('board-detail')
  await page.keyboard.press('Escape')
  await dlg.waitFor({ state: 'hidden' })
  pass('当前板块已确认来源，只能另行确认模拟起点，不可历史回测')
}
async function minutes() {
  await create(stock)
  await picker.fill('影石创新')
  await dlg.getByRole('option').filter({ hasText: '688775' }).first().click()
  for (const minutes of [1, 30, 60, 15, 5]) {
    await dlg.getByRole('combobox', { name: /K 线周期/ }).click()
    await dlg.getByRole('option', { name: minutes + ' 分钟', exact: true }).click()
    await dlg.getByText(minutes === 1 ? /仅支持新浪近期/ : /BaoStock 前复权行情/).waitFor()
  }
  await dlg.getByLabel('按已收盘日线计算').first().check()
  await act('添加条件').click()
  await act('移除条件 3').click()
  await scroll(dlg.getByText('条件 1', { exact: true }))
  await shot('conditions')
  const gap = await act('预览策略').evaluate((el) => {
    const pane = el.closest('[data-detail-body]')
    return Math.abs(
      pane.getBoundingClientRect().bottom - el.parentElement.getBoundingClientRect().bottom,
    )
  })
  assert.ok(gap <= 1, '表单底部漏出滚动内容 ' + gap)
  assert.ok(await dlg.getByPlaceholder('搜索沪深股票名称或代码').isVisible())
  assert.equal(await dlg.getByText('没有搜索到？填写股票或场内基金').count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await scroll(dlg.getByText('卖出条件', { exact: true }))
  await shot('exits-mobile')
  for (const box of await dlg.locator('input[type=checkbox]').all()) {
    if (/收益率|持有满/.test(await box.locator('..').innerText())) await box.uncheck()
  }
  assert.ok(await act('预览策略').isDisabled())
  await dlg.getByRole('checkbox', { name: /持有满/ }).check()
  await commission.fill('')
  assert.equal(await commission.inputValue(), '')
  await act('预览策略').click()
  assert.ok(await commission.evaluate((el) => el.validity.valueMissing))
  await commission.fill('2.5')
  await page.setViewportSize({ width: 1440, height: 960 })
  const summary = await preview()
  assert.match(summary, /5 分钟/)
  assert.match(summary, /已完成日线/)
  assert.doesNotMatch(summary, /深证光伏|持仓收益率/)
  await shot('stock-review')
  await save(stock)
  pass('已确认的股票、跨周期条件、移除条件、空费用和无退出校验')
  await run(stock)
}
async function historical() {
  await create(past)
  await tab('按板块').click()
  await box.fill('光伏')
  await dlg.getByText('当前名单', { exact: true }).click()
  const calendar = page.getByRole('dialog', { name: '选择日期', exact: true })
  await calendar.getByRole('button', { name: '上一月' }).click()
  await calendar.getByRole('button', { name: '10', exact: true }).click()
  const summary = await preview()
  assert.match(summary, /只可在 .* 至 .* 之间回测/)
  await shot('history-review')
  await save(past)
  await run(past, true)
}
async function scheduleLimits() {
  const panel = page.locator('summary').filter({ hasText: '系统运行与记录' })
  await panel.click()
  await title('后台设置').click()
  const length = dlg.getByRole('spinbutton', { name: /回测样本长度/ })
  await length.fill('2558')
  await act('预览后台约定').click()
  assert.ok(await length.evaluate((input) => input.validity.rangeOverflow))
  await length.fill('2557')
  await scroll(length)
  await shot('schedule-length')
  await act('预览后台约定').click()
  await dlg.getByText(/每次核对 7 年/).waitFor()
  await act('返回修改').click()
  assert.equal(await length.inputValue(), '2557')
  await page.keyboard.press('Escape')
  await dlg.waitFor({ state: 'hidden' })
  await panel.click()
  pass('后台样本长度拦截 2558 天，2557 天按七年预览，返回修改保留天数')
}
async function verifyStored() {
  for (const name of [stock, board, past]) await title(name).waitFor()
  const row = page.getByRole('row').filter({ has: title(past) })
  assert.match(await row.innerText(), /已回测/)
  await shot('inventory')
  await verifyMenu(board, false, true)
  assert.match(await dlg.innerText(), /确认模拟起点/)
  await page.keyboard.press('Escape')
  await verifyMenu(stock, true, true)
  await act('策略规则').click()
  assert.match(await dlg.innerText(), /5 分钟/)
  assert.match(await dlg.innerText(), /按已完成日线/)
  assert.match(await dlg.innerText(), /佣金 2.5 基点/)
  pass('进程重启后 3 条策略、名单用途、费用、跨周期规则和回测状态保留')
}
try {
  await enter()
  await title('验证与演进').click()
  if (process.env.HUOHUO_SMOKE_REUSE === '1' || process.argv.includes('restart'))
    await verifyStored()
  else {
    await current()
    await minutes()
    await historical()
    await scheduleLimits()
  }
  assert.deepEqual(errors, [])
} catch (e) {
  await page.screenshot({ path: join(out, 'strategy-failure.png') })
  console.log(errors, (await page.locator('body').innerText()).slice(-660))
  throw e
} finally {
  await browser.close()
}
