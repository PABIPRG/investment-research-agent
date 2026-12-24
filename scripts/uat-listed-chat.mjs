/** Real DSH prompt, native stock confirmations and tools. Only readers/model are fixtures. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { openCoverage, sourceTab, selectSetting } from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/stock-list')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const { page, browser, enter, errors, button } = await controlBrowser(out, {
  width: 1360,
  height: 900,
})
const shot = (name) => page.screenshot({ path: join(out, 'issuer-' + name + '.png') })
const calls = async () =>
  (await readFile(join(runtime.instance, 'listed-samples.jsonl'), 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
const checks = []
const pass = (label) => {
  checks.push(label)
  console.log(label)
}
const ask = '帮我看看股票002594、920185，最近有什么变化？'
const primary = '公告回放 002594 ok primary、920185 ok primary'

async function send(query, expected, codes = ['002594', '920185'], disclosureChoice) {
  const offset = (await calls()).length
  await button('新对话').first().click()
  await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  const editor = page.locator('[contenteditable=true]:visible').first()
  await editor.fill(query)
  await editor.press('Enter')
  for (const code of codes) {
    await page
      .getByText(new RegExp('^股票 · .* · ' + code + ' · '))
      .first()
      .click()
  }
  if (disclosureChoice) {
    await page.getByText('本轮公告和财报查哪些市场？', { exact: true }).waitFor()
    await page.getByText(disclosureChoice, { exact: true }).click()
  } else {
    assert.equal(await page.getByText('核对两地披露', { exact: true }).count(), 0)
  }
  await page.getByRole('button', { name: /^提交/ }).last().click()
  await page.getByText(expected, { exact: true }).first().waitFor()
  await page.getByText('正在处理', { exact: true }).first().waitFor({ state: 'hidden' })
  return (await calls()).slice(offset)
}

async function changeScope(value) {
  const source = page.getByRole('region', { name: '行情与基础数据源' })
  const before = await calls()
  await button('设置').first().click()
  await button('资料源').first().click()
  await sourceTab(page, '市场覆盖')
  await openCoverage(source, '港股', '发行人对照')
  await source.getByText(/A\+H 联读需要核对/).waitFor()
  const row = source.getByRole('listitem').filter({ hasText: '实际来源 · 巨潮资讯' })
  await row.getByRole('button', { name: '使用范围', exact: true }).click()
  const dialog = page.locator('dialog[open]').last()
  const query = dialog.getByLabel('查询', { exact: true })
  if (!value) assert.equal(await query.getAttribute('value'), 'deny')
  await selectSetting(query, value)
  await dialog.getByRole('button', { name: '保存使用范围' }).click()
  await button('保存使用范围').waitFor({ state: 'hidden' })
  await row.getByText(value ? '暂不能用于对话' : '已允许对话处理').waitFor()
  if (value) await row.getByText(/^已禁止查询/).waitFor()
  await shot(value ? 'disabled' : 'enabled')
  await page.keyboard.press('Escape')
  await source.waitFor({ state: 'hidden' })
  assert.deepEqual(await calls(), before)
  await page.reload()
  await page.locator('[data-huohuo-navigation]').waitFor()
}
const notices = (values) =>
  values.filter(([kind]) => kind === 'announcement').map(([, code]) => code)
try {
  page.setDefaultTimeout(12000)
  await enter()
  const local = await send('只看 A 股，' + ask, primary)
  assert.ok(
    !local.some(
      ([kind, code]) =>
        kind === 'issuer' || code === 'HKEX' || (code.length === 5 && kind === 'announcement'),
    ),
  )
  assert.deepEqual(notices(local), ['002594', '920185'])
  pass('限定境内，自动确认到批量工具均未访问港股')
  for (const query of [ask + '港股除外', '港股不看，' + ask]) {
    const restricted = await send(query, primary)
    assert.deepEqual(notices(restricted), ['002594', '920185'])
    assert.ok(!restricted.some(([kind, code]) => kind === 'issuer' || code === 'HKEX'))
  }
  await shot('exclude-hk')
  pass('句尾“港股除外”和句首“港股不看”都只请求境内公告')
  const ambiguous = '帮我看看股票比亚迪、920185，最近有什么变化？'
  const single = await send(ambiguous, primary, undefined, '只看所选市场')
  assert.deepEqual(notices(single), ['002594', '920185'])
  assert.ok(!single.some(([kind]) => kind === 'issuer'))
  pass('同名两地候选选定深市后，只看所选市场就不再联读港股公告')
  const linked = await send(
    ambiguous,
    '公告回放 002594 ok both、920185 ok primary',
    undefined,
    '核对两地披露',
  )
  assert.deepEqual(notices(linked), ['002594', '920185', '01211'])
  pass('另一次原生选择允许核对两地，仅为同一发行人补充港股公告')
  const both = await send(ask, '公告回放 002594 ok both、920185 ok primary')
  assert.deepEqual(notices(both), ['002594', '920185', '01211'])
  assert.ok(both.some(([kind, market]) => kind === 'issuer' && market === 'HKEX'))
  await shot('linked')
  pass('仅确认两个境内标的，先查两份公告，再核实并联读对应 H 股')
  const hk = await send(
    '看看股票81211、00700，最近有什么变化？',
    '公告回放 81211 ok both、00700 ok unpaired',
    ['81211', '00700'],
  )
  assert.deepEqual(notices(hk), ['01211', '00700', '002594'])
  pass('人民币柜台按同股披露主体联读，独立港股保留单边结果')
  await changeScope('deny')
  const denied = await send(ask, '公告回放 002594 ok restricted、920185 ok primary')
  assert.deepEqual(notices(denied), ['002594', '920185'])
  assert.ok(!denied.some(([kind]) => kind === 'issuer'))
  pass('设置禁止港股发行人对照，刷新后境内公告可读，未查询任何发行人对照')
  await changeScope('')
  const restored = await send(ask, '公告回放 002594 ok both、920185 ok primary')
  assert.deepEqual(notices(restored), ['002594', '920185', '01211'])
  pass('恢复该项范围，刷新后重新核实关联，设置操作本身未访问来源')
  assert.deepEqual(errors, [])
  await writeFile(join(out, 'issuer-checks.json'), JSON.stringify(checks))
} catch (err) {
  console.error((await page.locator('body').innerText()).slice(-650))
  await shot('failed')
  throw err
} finally {
  await browser.close()
}
