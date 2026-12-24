/** Run against a fresh local --serve --sources fixture, then again with --after-restart. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import {
  connectionAction,
  openCoverage,
  connectionRow,
  selectSetting,
  sourceTab,
} from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const restart = process.argv.includes('--after-restart')
const desktop = { width: 1360, height: 900 }
const { browser, page, enter, errors } = await controlBrowser(out, desktop)
const results = []
const pass = (label) => {
  results.push(label)
  console.log('通过', label)
}
const role = (parent, kind, name) => parent.getByRole(kind, { name, exact: true })
const scope = (p) => p.getByRole('dialog', { name: /^使用范围 · / })
const source = (p) => role(p, 'region', '行情与基础数据源')
const dialog = scope(page)
const list = role(dialog, 'region', '适用范围')
const btn = (name) => role(dialog, 'button', name)
const right = (name) => role(dialog, 'combobox', name)
const mark = (name) => role(list, 'checkbox', name)
const range = (market) => market + ' · 公司公告 · 巨潮资讯'
const markets = ['沪深', '北交所', '港股']
const save = btn('保存使用范围')
const cancel = async () => {
  await btn('取消').click()
  await dialog.waitFor({ state: 'hidden' })
}
const shot = async (name) =>
  page.screenshot({ path: join(out, 'scope-' + name + '.png'), animations: 'disabled' })
const frames = () =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
const value = async (name, v) => assert.equal(await right(name).getAttribute('value'), v, name)
const hit = async (control) =>
  assert.ok(
    await control.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }),
    '控件被遮挡',
  )
const samples = async () => {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  return readFile(join(runtime.instance, 'samples.jsonl'), 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return ''
  })
}
const writes = []
page.on('request', (req) => {
  if (
    new URL(req.url()).pathname.endsWith('/api/huohuo/data-plane-command') &&
    req.method() === 'POST'
  ) {
    const { command } = req.postDataJSON()
    writes.push(command?.scope)
  }
})
async function settings(p) {
  // The shell reads the seeded holding on first run and reload. Only start
  // measuring after that quote is visible, before opening Settings.
  await p.locator('[data-huohuo-account]').getByText('20.00', { exact: true }).first().waitFor()
  const baseline = await samples()
  await role(p, 'button', '设置').first().click()
  await role(p, 'button', '资料源').first().click()
  await role(source(p), 'button', '添加数据源').waitFor()
  return baseline
}
async function open(name = '巨潮资讯', p = page) {
  await connectionAction(connectionRow(source(p), name), '使用范围')
  await role(scope(p), 'combobox', '查询').waitFor()
  await frames()
}
async function resize(width, height) {
  await page.setViewportSize({ width, height })
  await frames()
  await list.waitFor()
  await frames()
  assert.ok(
    await dialog.evaluate((d) =>
      [d, ...d.querySelectorAll('[data-detail-body],form,section,[role=group]')].every(
        (n) => n.clientWidth + 1 >= n.scrollWidth,
      ),
    ),
  )
  await hit(save)
}
async function coverageLayout() {
  const region = source(page)
  const grid = role(region, 'table', '市场覆盖情况')
  const cell = role(grid, 'button', '港股 · 公司公告')
  const checkWidth = () =>
    region.evaluate((el) =>
      [el, ...el.querySelectorAll('table, th, td, button')].every(
        (n) => n.clientWidth + 1 >= n.scrollWidth,
      ),
    )
  for (const width of [390, 320]) {
    await page.emulateMedia({ colorScheme: width === 390 ? 'light' : 'dark' })
    await page.setViewportSize({ width, height: width === 390 ? 844 : 680 })
    await frames()
    await sourceTab(page, '市场覆盖')
    await cell.waitFor()
    assert.ok(await checkWidth(), '总览超出屏幕')
    await hit(cell)
    await shot('coverage-' + width)
    await cell.press('Enter')
    const detail = role(region, 'region', '港股 · 公司公告的来源')
    await detail.waitFor()
    assert.equal(await role(detail, 'combobox', '取数偏好').count(), 0)
    await frames()
    assert.ok(await checkWidth(), '单一来源详情被裁切')
    await hit(role(detail, 'button', '使用范围'))
    await shot('detail-' + width)
    await role(detail, 'button', '收起').click()
    await detail.waitFor({ state: 'hidden' })
    assert.ok(await cell.evaluate((el) => el === document.activeElement))
    const multi = await openCoverage(region, '沪深', '日线行情')
    await role(multi, 'combobox', '取数偏好').waitFor()
    assert.ok(await checkWidth(), '多来源详情被裁切')
    for (const market of ['沪深', '北交所'])
      assert.equal(await role(grid, 'button', market + ' · 产业链基础清单').innerText(), '待设置')
    const universe = await openCoverage(region, '北交所', '产业链基础清单')
    await universe.getByText(/沪深和北交所一起更新/).waitFor()
    await universe.getByText('批量查询待确认', { exact: true }).waitFor()
    assert.ok(await checkWidth(), '产业链基础清单详情被裁切')
    await hit(role(universe, 'button', '使用范围'))
    await sourceTab(page, '我的数据源')
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await page.setViewportSize(desktop)
  await frames()
  await role(region, 'button', '添加数据源').waitFor()
  assert.equal(writes.length, 0)
  pass('390 和 320 像素总览与单、多来源不横向溢出，键盘展开、收起后焦点回到原格')
  pass('产业链基础清单显示两地权限要求和未确认的批量查询')
}

async function defaults() {
  await open()
  const query = right('查询')
  const row = query.locator('xpath=ancestor::label[1]')
  const model = right('发送给模型')
  const advanced = dialog.locator('summary').filter({ hasText: '高级设置' })
  await btn(range('沪深')).click()
  assert.equal(await query.innerText(), '跟随默认设置')
  await row.getByText('当前允许', { exact: true }).waitFor()
  assert.equal(await model.count(), 0)
  await advanced.click()
  await model.waitFor()
  await right('导出明细').waitFor()
  await shot('advanced')
  await advanced.click()
  await btn(range('港股')).click()
  await row.getByText('当前暂不使用', { exact: true }).waitFor()
  await value('查询', '')
  await btn('批量设置').click()
  await mark(range('沪深')).check()
  await row.getByText('当前权限不同', { exact: true }).waitFor()
  await value('查询', '')
  await selectSetting(query, 'unknown')
  assert.equal(await query.innerText(), '暂不使用（待确认）')
  await value('查询', 'unknown')
  await shot('hold')
  assert.ok(await save.isEnabled())
  await selectSetting(query, '')
  assert.ok(await save.isDisabled())
  await cancel()
  assert.equal(writes.length, 0)
  pass('跟随默认显示各市场实际权限，待确认是单独设置，恢复默认后没有改动，查看高级设置不写入')
}

async function longList() {
  await open('AKShare 聚合公开接口')
  await btn('批量设置').click()
  assert.ok(await right('查询').isDisabled())
  assert.ok(await save.isDisabled())
  await btn('全选所有范围').click()
  assert.equal(await list.getByRole('checkbox', { checked: true }).count(), 25)
  assert.equal(await mark('沪深默认范围').count(), 0)
  await btn('取消全选沪深').click()
  assert.equal(await list.getByRole('checkbox', { checked: true }).count(), 3)
  await btn('定位到港股').click()
  await hit(mark('港股 · 港币柜台历史行情 · 新浪'))
  await btn('取消全选港股').click()
  assert.equal(await list.getByRole('checkbox', { checked: true }).count(), 1)
  await btn('全选港股').click()
  await selectSetting(right('查询'), 'deny')
  await shot('long')
  await cancel()
  assert.equal(writes.length, 0)
  pass('25 个具体范围全选不含默认，分市场取消与再选互不干扰，定位后可点击')
}
async function mobileCancel() {
  await open()
  await btn('批量设置').click()
  for (const market of markets) await mark(range(market)).check()
  await selectSetting(right('查询'), 'deny')
  await page.emulateMedia({ colorScheme: 'dark' })
  await resize(390, 844)
  assert.equal(await list.getByRole('checkbox', { checked: true }).count(), 3)
  await btn('定位到港股').click()
  await hit(mark(range('港股')))
  await selectSetting(right('本地查看'), 'allow')
  await shot('mobile')
  await resize(320, 640)
  await value('本地查看', 'allow')
  await value('查询', 'deny')
  await btn('定位到北交所').click()
  await hit(mark(range('北交所')))
  await shot('narrow')
  await cancel()
  await page.setViewportSize(desktop)
  await frames()
  await role(source(page), 'button', '添加数据源').waitFor()
  await frames()
  assert.equal(await dialog.count(), 0)
  await page.emulateMedia({ colorScheme: 'light' })
  await open()
  await btn(range('港股')).click()
  await value('查询', '')
  await value('本地查看', '')
  assert.ok(await save.isDisabled())
  await cancel()
  assert.equal(writes.length, 0)
  pass('390 和 320 像素均可调整，切屏保留多选，取消后立即切回桌面不再恢复草稿')
}
async function edit() {
  await open()
  assert.equal(await list.getByRole('group').count(), 3)
  assert.equal(await list.getByRole('checkbox').count(), 0)
  await shot('overview')
  await btn('批量设置').click()
  for (const m of markets) await mark(range(m)).check()
  await selectSetting(right('查询'), 'allow')
  await dialog.getByText('3 个范围待保存', { exact: true }).waitFor()
  await shot('batch')
  await btn('逐项调整').click()
  await btn(range('港股')).click()
  await selectSetting(right('查询'), 'deny')
  await list.getByText('共 6 个具体范围，3 个待保存', { exact: true }).waitFor()
  await shot('exception')
  await btn('批量设置').click()
  assert.ok(await mark(range('港股')).isChecked())
  await list.getByText('另有 2 个未选范围的修改会一起保存。').waitFor()
  for (const market of markets.slice(0, 2)) await mark(range(market)).check()
  await mark(range('港股')).uncheck()
  await list.getByText('另有 1 个未选范围的修改会一起保存。').waitFor()
  await value('查询', 'allow')
  await shot('uncheck')
  await mark(range('港股')).check()
  await value('查询', 'mixed')
  await right('查询').click()
  const mixed = role(page, 'option', '设置不同')
  assert.equal(await mixed.getAttribute('aria-disabled'), 'true')
  await right('查询').press('Escape')
  await selectSetting(right('本地查看'), 'allow')
  await value('查询', 'mixed')
  await shot('mixed')
  await resize(390, 844)
  await value('查询', 'mixed')
  await value('本地查看', 'allow')
  assert.equal(await list.getByRole('checkbox', { checked: true }).count(), 3)
  await btn('定位到港股').click()
  await shot('compact')
  await resize(desktop.width, desktop.height)
  await value('查询', 'mixed')
  assert.equal(writes.length, 0)
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(writes.length, 1)
  const rules = writes[0].rules
  assert.equal(rules.length, 3)
  for (const m of ['CN', 'BSE', 'HKEX']) {
    assert.deepEqual(
      rules.find((r) => r.market === m),
      {
        market: m,
        capability: 'announcements',
        upstream: 'cninfo',
        rights: { query: m === 'HKEX' ? 'deny' : 'allow', local: 'allow' },
      },
    )
  }
  pass('三地公告同时设查询，港股单独禁止，再批量设置本地查看，只提交一次且保留差异')
}
async function readBack() {
  await open()
  await list.getByText('共 6 个具体范围，3 个已单独设置', { exact: true }).waitFor()
  await value('查询', '')
  for (const m of markets) {
    await btn(range(m)).click()
    await value('查询', m === '港股' ? 'deny' : 'allow')
    await value('本地查看', 'allow')
  }
  await shot(restart ? 'restart' : 'readback')
  for (const other of [
    '沪深 · 公司资料 · 巨潮资讯',
    '沪深 · 发行人对照 · 巨潮资讯',
    '港股 · 发行人对照 · 巨潮资讯',
  ]) {
    await btn(other).click()
    await value('查询', '')
    await value('本地查看', '')
  }
  await cancel()
  await sourceTab(page, '市场覆盖')
  const cell = role(source(page), 'button', '港股 · 公司公告')
  assert.equal(await cell.innerText(), '已禁止')
  const detail = await openCoverage(source(page), '港股', '公司公告')
  assert.equal(await role(detail, 'combobox', '取数偏好').count(), 0)
  const row = source(page).getByRole('listitem').filter({ hasText: '实际来源 · 巨潮资讯' }).first()
  await row.getByText(/^已禁止查询/).waitFor()
  await role(row, 'button', '使用范围').click()
  await btn(range('港股')).waitFor()
  assert.equal(await btn(range('港股')).getAttribute('aria-pressed'), 'true')
  await value('查询', 'deny')
  await cancel()
  await sourceTab(page, '我的数据源')
  pass(
    (restart ? '重启' : '刷新') +
      '后逐项核对全部 6 个范围和默认项，市场覆盖直接打开港股公告并显示已禁止查询',
  )
}
async function conflict(baseline) {
  const name = 'AKShare 聚合公开接口'
  await open(name)
  await btn('批量设置').click()
  await btn('全选所有范围').click()
  await selectSetting(right('查询'), 'deny')
  assert.equal(await samples(), baseline)
  const newer = await controlBrowser(out, desktop)
  try {
    await newer.enter()
    baseline = await settings(newer.page)
    await open(name, newer.page)
    const other = scope(newer.page)
    await role(other, 'spinbutton', '最多查询自然日').fill('91')
    await role(other, 'button', '保存使用范围').click()
    await other.waitFor({ state: 'hidden' })
    assert.deepEqual(newer.errors, [])
  } finally {
    await newer.browser.close()
  }
  await save.click()
  await dialog
    .getByRole('alert')
    .filter({ hasText: /已改变|刷新后重新确认/ })
    .waitFor()
  await value('查询', 'deny')
  await shot('conflict')
  await cancel()
  await role(source(page), 'button', '刷新数据源').click()
  await role(source(page), 'button', '刷新数据源').and(page.locator(':enabled')).waitFor()
  await open(name)
  assert.equal(await role(dialog, 'spinbutton', '最多查询自然日').inputValue(), '91')
  await btn('批量设置').click()
  await btn('全选所有范围').click()
  await value('查询', '')
  await cancel()
  assert.equal(await samples(), baseline)
  pass('另一窗口先保存 91 天限制，旧窗口批量写入被拒绝，刷新确认没有覆盖')
}

try {
  page.setDefaultTimeout(9000)
  await enter()
  let baseline = await settings(page)
  if (!restart) {
    await coverageLayout()
    await defaults()
    await longList()
    await mobileCancel()
    await edit()
    assert.equal(await samples(), baseline)
    await page.reload()
    baseline = await settings(page)
  }
  await readBack()
  assert.equal(await samples(), baseline)
  if (!restart) await conflict(baseline)
  assert.equal(writes.length, restart ? 0 : 2)
  assert.deepEqual(errors, [])
  pass('打开设置、调整范围和保存未额外触发检测或取数，没有页面异常')
  await writeFile(
    join(out, restart ? 'scope-restart.json' : 'scope-checks.json'),
    JSON.stringify(results, null, 2),
  )
} catch (e) {
  await shot('failure')
  console.error(
    String(e.stack)
      .replace(/token=[^ ]+/g, '[redacted]')
      .slice(0, 800),
  )
  process.exitCode = 1
} finally {
  await browser.close()
}
