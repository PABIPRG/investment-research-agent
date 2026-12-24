/** Run with smoke-skills --serve --revision-impact in a private, disposable instance. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { connectionAction, connectionRow, selectSetting } from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const { browser, page, button, errors, enter } = await controlBrowser(out, {
  width: 1360,
  height: 910,
})
const restart = process.argv.includes('--after-restart')
const pass = (label) => console.log('通过', label)
const shot = (label) => page.screenshot({ path: join(out, 'revision-' + label + '.png') })
const source = page.getByRole('region', { name: '行情与基础数据源' })
const dialog = page.getByRole('dialog', { name: /使用情况 · BaoStock/ })
const result = dialog.getByRole('region', { name: '更正影响结果' })
const lookup = dialog.getByRole('button', { name: '查询影响', exact: true })
const symbol = dialog.getByLabel('证券代码', { exact: true })
const version = dialog.getByPlaceholder('留空查全部版本')
const field = dialog.getByRole('combobox', { name: '更正字段' })
const rows = result.getByRole('listitem')
const query = async () => {
  await lookup.click()
  await result.waitFor()
  return await result.innerText()
}
async function fits() {
  assert.ok(
    await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll('form,section,li,input')].every(
        (n) => n.scrollWidth <= n.clientWidth + 1,
      ),
    ),
    '历史明细或表单出现横向溢出',
  )
}

async function open() {
  await button('设置').first().click()
  await button('资料源').first().click()
  await fillLookup()
}
async function fillLookup() {
  await connectionAction(connectionRow(source, 'BaoStock'), '使用情况')
  await dialog.getByText('查询行情更正影响', { exact: true }).click()
  await symbol.fill('600519')
  assert.ok(await lookup.isDisabled())
  await pickDate(dialog)
}
async function pickDate(panel) {
  await panel.getByText('选择交易日', { exact: true }).click()
  const calendar = page.getByRole('dialog', { name: '选择日期', exact: true })
  const now = new Date()
  for (let i = now.getFullYear(); i > 2025; i--) await calendar.getByLabel('上一年').click()
  for (let i = now.getMonth(); i > 0; i--) await calendar.getByLabel('上一月').click()
  await calendar.getByRole('button', { name: '2', exact: true }).click()
  await calendar.waitFor({ state: 'hidden' })
}

async function hongKongLookup() {
  await connectionAction(connectionRow(source, 'AKShare 聚合公开接口'), '使用情况')
  const panel = page.getByRole('dialog', { name: /使用情况 · AKShare/ })
  await panel.getByText('查询行情更正影响', { exact: true }).click()
  await selectSetting(panel.getByRole('combobox', { name: '市场', exact: true }), 'HKEX')
  const code = panel.getByLabel('证券代码', { exact: true })
  await code.fill('00700')
  await pickDate(panel)
  await selectSetting(panel.getByRole('combobox', { name: '更正字段' }), 'close')
  const submit = panel.getByRole('button', { name: '查询影响', exact: true })
  await submit.click()
  const found = panel.getByRole('region', { name: '更正影响结果' })
  await found.getByText(/港股收盘复核/).waitFor()
  assert.equal(await found.getByRole('listitem').count(), 2)
  await found.scrollIntoViewIfNeeded()
  await shot('hk')
  await code.fill('80700')
  await submit.click()
  await found.waitFor()
  assert.equal(await found.getByRole('listitem').count(), 0)
  await panel.getByRole('button', { name: '完成', exact: true }).click()
  await panel.waitFor({ state: 'hidden' })
  pass('AKShare 可选港股，00700 收盘价命中研究与报告，换代码不串柜台')
}

async function changeDuringRead() {
  const pattern = '**/api/huohuo/data-plane-command'
  const pending = Promise.withResolvers()
  const resume = Promise.withResolvers()
  const released = Promise.withResolvers()
  await page.route(pattern, async (route) => {
    if (route.request().postDataJSON()?.command?.action !== 'revision') return route.continue()
    const response = await route.fetch()
    pending.resolve()
    await resume.promise
    await route.fulfill({ response })
    released.resolve()
  })
  await lookup.click()
  await dialog.getByText('正在查询…', { exact: true }).waitFor()
  await pending.promise
  await symbol.fill('000001')
  resume.resolve()
  await released.promise
  await page.unroute(pattern)
  assert.ok(!(await result.isVisible()))
  assert.doesNotMatch(await query(), /资料筛选日报|volume-first|volume-next/)
  await symbol.fill('600519')
  await page.route(pattern, (route) => route.abort(), { times: 1 })
  await lookup.click()
  await dialog
    .getByRole('alert')
    .filter({ hasText: /暂时无法/ })
    .waitFor()
  assert.ok(!(await result.isVisible()))
  assert.match(await query(), /资料筛选日报/)
  pass('改条件后忽略迟到的结果，读取中断可重试')
}
async function run() {
  await enter()
  await open()
  const original = await query()
  assert.match(original, /已使用\s*3\s*项.*可能受影响\s*1\s*项/)
  assert.equal(await rows.count(), 4)
  assert.doesNotMatch(original, /只看收盘价|PRIVATE|reference_json/)
  const report = rows.filter({ hasText: '资料筛选日报' })
  const body = await report.innerText()
  assert.match(body, /筛选/)
  const fingerprint = body.match(/\b[a-f0-9]{16}\b/)[0]
  const saved = join(out, 'revision-original.txt')
  if (restart) {
    assert.equal(original, await readFile(saved, 'utf8'))
    pass('重启后仍查到相同的报告、筛选条件、原版本与旧记录')
  } else {
    await writeFile(saved, original)
    await fits()
    await report.scrollIntoViewIfNeeded()
    await shot('volume')
    pass('成交量命中筛选报告，排除只用收盘价的报告，旧记录单列')
    await version.fill(fingerprint)
    const selected = await query()
    assert.match(selected, /资料筛选日报/)
    assert.doesNotMatch(selected, /volume-next/)
    await version.fill('0000000000000000')
    assert.match(await query(), /未查到匹配项/)
    await version.fill('')
    await selectSetting(field, 'close')
    const price = await query()
    assert.match(price, /只看收盘价/)
    assert.doesNotMatch(price, /volume-first|volume-next/)
    pass('按旧版本和收盘价分别查询，未命中的版本不会混入')
    await selectSetting(field, 'volume')
    await changeDuringRead()
    await dialog.getByRole('button', { name: '完成', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const desktop = await source.elementHandle()
    await page.setViewportSize({ width: 390, height: 844 })
    // DSH replaces the settings tree at the narrow layout breakpoint.
    await page.waitForFunction((old) => !old.isConnected, desktop)
    await desktop.dispose()
    await fillLookup()
    await symbol.scrollIntoViewIfNeeded()
    await fits()
    await shot('mobile')
    await version.fill(fingerprint)
    assert.match(await query(), /资料筛选日报/)
    await report.scrollIntoViewIfNeeded()
    await shot('mobile-result')
    await fits()
    pass('窄屏可改版本并展开结果，表单和记录无横向滚动')
  }
  await dialog.getByRole('button', { name: '完成', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await hongKongLookup()
  await page.keyboard.press('Escape')
  await source.waitFor({ state: 'hidden' })
  if (!restart) {
    await page.setViewportSize({ width: 1360, height: 910 })
    const editor = page.locator('[contenteditable=true]:visible').first()
    await editor.fill('BaoStock 的 600519 在 2025-01-02 更正成交量，哪些报告用过？')
    await editor.press('Enter')
    await page
      .getByText(/已核对成交量使用记录，找到一份/)
      .first()
      .waitFor()
    await shot('chat')
    pass('DSH 对话实际调用只读工具，核对报告数与不确定项，未传出私有标题')
  }
  assert.deepEqual(errors, [])
}
try {
  page.setDefaultTimeout(12_000)
  await run()
} catch (e) {
  await shot('failure')
  throw e
} finally {
  await browser.close()
}
