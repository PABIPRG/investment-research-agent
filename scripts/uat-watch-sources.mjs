/** Fresh smoke-skills --serve --watch-sources, then restart with the same fixture. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { connectionRow, connectionAction, selectSetting, optionValues } from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const restart = process.argv.includes('--after-restart')
const { browser, page, button, enter, errors } = await controlBrowser(out, { width: 1360, height: 910 })
const dialog = page.locator('dialog[open]').last()
const click = (name) => dialog.getByRole('button', { name, exact: true }).click()
const seen = (text) => dialog.getByText(text).first().waitFor()
const checks = []
const pass = (info) => {
  checks.push(info)
  console.log(info)
}
const shot = (name) => page.screenshot({ path: join(out, name + '.png') })
const fit = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)

async function detail() {
  await button('我的委托').first().click()
  const cards = page.getByRole('list', { name: '委托卡片' })
  const low = cards.getByRole('listitem').filter({ hasText: '低吸提醒' })
  await low.getByRole('button', { name: '详情', exact: true }).click()
}

async function bind() {
  await detail()
  await seen(/做T观察尚未开始/)
  assert.equal(await dialog.getByText(/正在观察/).count(), 0)
  await shot('waiting')
  await click('为本次观察选择资料源')
  await seen(/低吸参考价仍取自原委托/)
  const primary = dialog.getByRole('combobox', { name: '主用', exact: true })
  assert.equal(await primary.count(), 2)
  await selectSetting(primary.first(), /观察行情乙 · 新浪/)
  await selectSetting(primary.last(), /观察行情乙/)
  await click('核对约定')
  await seen(/低吸参考价仍取自原委托/)
  await seen(/主用 观察行情乙/)
  await shot('confirm')
  await click('确认保存约定')
  await seen('已保存来源约定')
  await click('完成')
  await seen(/正在观察/)
  await page.reload()
  await detail()
  await seen(/正在观察/)
  await click('查看观察来源')
  await seen(/主用 观察行情乙/)
  await click('取消')
  pass('原低吸仍用甲，观察单独确认乙后才开始，刷新仍能查到乙')
  await page.setViewportSize({ width: 390, height: 844 })
  await seen(/正在观察/)
  assert.ok(await fit())
  await shot('active-mobile')
}

async function remove() {
  await detail()
  await seen(/正在观察/)
  await page.keyboard.press('Escape')
  await button('设置').first().click()
  await button('资料源').first().click()
  const region = page.getByRole('region', { name: '行情与基础数据源' })
  const source = connectionRow(region, '低吸行情甲')
  const open = () => connectionAction(source, '移除连接')
  await open()
  await seen('有 2 项需要处理')
  await seen(/低吸参考价来自此连接/)
  const watch = dialog.getByRole('combobox', { name: /低吸后做T观察的处理方式/ })
  const low = dialog.getByRole('combobox', { name: /低吸提醒.*的处理方式/ })
  assert.deepEqual(await optionValues(watch), ['', 'end'])
  await selectSetting(low, 'pause')
  assert.equal(await button('核对移除方案').isEnabled(), false)
  await selectSetting(watch, 'end')
  await shot('impact')
  await click('确认选择结束委托')
  await click('取消')
  await open()
  await seen('有 2 项需要处理')
  assert.equal(await watch.getAttribute('value'), '')
  pass('重启后甲仍有两项依赖，不能用乙改写参考价，取消后无预选结束')
  await selectSetting(low, 'pause')
  await selectSetting(watch, 'end')
  await click('确认选择结束委托')
  await click('核对移除方案')
  await click('确认处理并移除')
  await seen('已移除连接和本机凭据')
  await click('完成')
  await page.reload()
  await detail()
  await seen(/本次观察已取消/)
  await seen('已暂停')
  assert.equal(await dialog.getByText(/正在观察/).count(), 0)
  assert.equal(await dialog.getByRole('button', { name: '查看观察来源' }).count(), 0)
  await shot('cancelled')
  pass('处理并移除甲后，原委托已暂停，关联观察已取消，刷新未恢复')
}

try {
  page.setDefaultTimeout(11000)
  await enter()
  if (restart) await remove()
  else await bind()
  assert.deepEqual(errors, [])
} catch (error) {
  await shot(restart ? 'remove-failed' : 'bind-failed')
  console.error((await page.locator('body').innerText()).slice(-660))
  throw error
} finally {
  await browser.close()
  await writeFile(join(out, restart ? 'watch-restart.json' : 'watch-checks.json'), JSON.stringify({ checks, errors }))
}
