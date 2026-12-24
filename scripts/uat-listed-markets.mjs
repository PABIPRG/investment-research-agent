/** Local DSH with --serve --stock-list. Repeat on the same instance with --after-restart. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { blockSource } from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/stock-list')
const { browser, page, button, enter, errors } = await controlBrowser(out, {
  width: 1300,
  height: 900,
})
const dialog = page.locator('dialog[open]').first()
const combo = dialog.getByRole('combobox', { name: '证券名称或代码' })
const next = button('下一步：核对影响')
const checks = []
const restart = process.argv.includes('--after-restart')
const fromChat = process.argv.includes('--from-chat')
const pass = (check) => {
  checks.push(check)
  console.log(check)
}
const shot = (name) => page.screenshot({ path: join(out, 'listed-' + name + '.png') })
const tab = (name) => page.getByRole('tab', { name, exact: true })
const row = (code) => page.getByRole('row').filter({ hasText: code })
const filter = page.getByLabel('搜索证券', { exact: true }).first()
async function open() {
  await button('持仓与自选').first().click()
  await page.getByRole('tab', { name: /^持仓 \d+/ }).waitFor()
}
async function choose(query, code, label) {
  await combo.fill(query)
  const hit = dialog.getByRole('option').filter({ hasText: code + ' · 股票' })
  await hit.waitFor()
  assert.ok((await hit.innerText()).includes(label), await hit.innerText())
  await hit.click()
}
async function cancel() {
  await button('取消').click()
  if (await button('放弃并关闭').isVisible()) await button('放弃并关闭').click()
  await dialog.waitFor({ state: 'hidden' })
}
async function save(label = '确认保存') {
  await button(label).click()
  await dialog.waitFor({ state: 'hidden' })
}
async function watch(query, code, market, size) {
  await button('添加自选').first().click()
  await choose(query, code, market)
  await next.click()
  await dialog
    .getByText(new RegExp(code + '.*' + market))
    .first()
    .waitFor()
  await save()
  await tab('自选 ' + size).waitFor()
  assert.ok((await row(code).innerText()).includes(market))
}
async function date(month, day) {
  const trigger = dialog.locator('button[aria-haspopup="dialog"]')
  const [y, m] = (await trigger.innerText()).split('-').map(Number)
  await trigger.click()
  const picker = page.getByRole('dialog', { name: '选择日期与时间' })
  for (let i = y; i > 2025; i--) await picker.getByRole('button', { name: '上一年' }).click()
  for (let i = 0; i < Math.abs(m - month); i++)
    await picker.getByRole('button', { name: m > month ? '上一月' : '下一月' }).click()
  await picker.getByRole('button', { name: String(day), exact: true }).click()
  await picker.getByRole('button', { name: '确定' }).click()
  assert.ok(
    (await trigger.innerText()).startsWith(
      '2025-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0'),
    ),
  )
}
async function trade(sell) {
  await tab('操作记录').click()
  await button('记录成交').first().click()
  await choose(sell ? '920799.BJ' : '830799', '920799', '原代码 830799')
  if (sell) await dialog.getByLabel('卖出', { exact: true }).check()
  await dialog.getByLabel('数量（股）').fill(sell ? '400' : '1000')
  await dialog.getByLabel('成交价格').fill(sell ? '12' : '10')
  await dialog.getByLabel('费用（元）').fill(sell ? '3' : '5')
  await date(sell ? 10 : 9, sell ? 9 : 30)
  if (!sell) {
    await dialog.getByLabel('只补录成交，不调整持仓').check()
    await next.click()
    await dialog.getByText(/920799 · 股票 · 北交所 · 人民币/).waitFor()
    await dialog.getByText('只补记录，不调整持仓').waitFor()
    await dialog.getByText(/北京时间/).waitFor()
    await shot('trade-only')
    await button('返回修改').click()
    await dialog.getByLabel('同步更新持仓').check()
    pass('仅补成交时也显示交易所、币种与交易日，返回修改不写入')
  }
  await next.click()
  await dialog
    .getByText(/北交所暂不支持自动价格提醒/)
    .first()
    .waitFor()
  if (!sell) await dialog.getByText(/成交当时代码 830799.*现代码 920799/).waitFor()
  await shot(sell ? 'sell' : 'buy')
  await save()
  await row(sell ? '920799 · 股票' : '830799')
    .first()
    .waitFor()
}
async function write() {
  await button('添加持仓').first().click()
  await choose('00700', '00700', '仅供研究和自选')
  await dialog.getByText(/暂不支持记账/).waitFor()
  assert.ok(await next.isDisabled())
  await shot('no-record')
  await cancel()
  await tab('持仓 0').waitFor()
  pass('港股不进入人民币持仓，取消无写入')
  await tab('自选 0').click()
  await watch('1211.HK', '01211', '香港 · 港币', 1)
  await watch('81211', '81211', '香港 · 人民币', 2)
  await watch('腾讯控股', '00700', '香港 · 港币', 3)
  await watch('835185', '920185', '北交所', 4)
  await filter.fill('835185')
  await row('920185').waitFor()
  await filter.fill('01211')
  await row('01211').waitFor()
  assert.equal(await row('81211').count(), 0)
  await filter.fill('')
  await shot('watch')
  await row('01211').getByRole('button', { name: '移除自选' }).click()
  await next.click()
  await save('确认移除')
  await tab('自选 3').waitFor()
  await row('81211').waitFor()
  assert.equal(await row('01211').count(), 0)
  pass('双柜台分开保存，只删除港币柜台，保留人民币柜台、独立港股和北交所自选')
  await trade(false)
  await trade(true)
  pass('换码前买入、换码后卖出，预览核对原始代码和提醒范围')
}
async function verify() {
  await tab('持仓 1').click()
  await filter.fill('830799')
  await row('920799').first().waitFor()
  await filter.fill('')
  await row('920799').first().waitFor()
  const holding = await row('920799').first().innerText()
  assert.match(holding, /北交所/)
  assert.match(holding, /600/)
  await shot(restart ? 'restored' : 'holding')
  await tab('操作记录').click()
  await row('830799').waitFor()
  assert.match(await row('830799').innerText(), /现代码 920799/)
  assert.equal(await row('920799').count(), 2)
  for (const key of ['920799', '830799']) {
    await filter.fill(key)
    assert.equal(await row('920799').count(), 2, '换码前后成交都应匹配 ' + key)
  }
  await filter.fill('')
  await row('830799')
    .getByText(/北京时间/)
    .first()
    .waitFor()
  await tab('自选 3').click()
  for (const code of ['00700', '81211', '920185']) await row(code).waitFor()
  assert.equal(await row('01211').count(), 0)
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .getByText(/81211.*人民币/)
    .first()
    .waitFor()
  await shot(restart ? 'restored-mobile' : 'mobile')
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  )
  pass(
    (restart ? '重启' : '刷新') + '后持仓汇总 600 股、两笔成交及三个自选保持，窄屏可识别正确柜台',
  )
}
async function visibleLine(term) {
  // A DSH confirmation card may scroll or collapse the end of the question.
  // Check the actual line against its ancestors before interacting with it.
  await page.waitForFunction((needle) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) {
      const line = walker.currentNode
      const start = line.textContent.indexOf(needle)
      if (start < 0) continue
      const range = new Range()
      range.setStart(line, start)
      range.setEnd(line, start + needle.length)
      for (const rect of range.getClientRects()) {
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        if (hit && line.parentElement.contains(hit)) return true
      }
    }
    return false
  }, term)
}

async function chatRecord(prompt, expected, save) {
  await button('新对话').first().click()
  await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  const editor = page.locator('[contenteditable=true]:visible').first()
  await editor.fill(prompt)
  await editor.press('Enter')
  await page.getByText('确认执行', { exact: true }).last().waitFor()
  const preview = await page.locator('body').innerText()
  for (const term of expected) assert.ok(preview.includes(term), term)
  if (prompt.includes('清零回放')) {
    await visibleLine('不新增卖出成交')
    await visibleLine('已核对券商余额')
    await shot(save ? 'clear-chat' : 'clear-chat-cancel')
  } else if (!prompt.includes('自选')) {
    await visibleLine('2025-09-30 10:00:00')
    await visibleLine('暂不支持自动价格提醒')
    await shot(save ? 'chat-trade' : 'chat-cancel')
  } else {
    await shot('chat-watch')
  }
  await page
    .getByText(save ? '确认执行' : '取消', { exact: true })
    .last()
    .click()
  const submit = page.getByRole('button', { name: /^提交/ }).last()
  if (await submit.isVisible()) await submit.click()
  await page
    .getByText(save ? '已保存回放记录' : '取消回放记录', { exact: true })
    .first()
    .waitFor()
  await page.getByText('正在处理', { exact: true }).first().waitFor({ state: 'hidden' })
}

// First run --from-chat, then --clear, then --cleared on the same disposable instance.
async function clearHoldings() {
  await open()
  await tab('持仓 1').click()
  await button('添加持仓').first().click()
  await choose('920185.BJ', '920185', '北交所')
  await dialog.getByLabel('数量（股）').fill('100')
  await dialog.getByLabel('成本（元/股').fill('20')
  await dialog.getByLabel('记录原因').fill('核对期初持仓')
  await next.click()
  await save()
  await tab('持仓 2').waitFor()
  await tab('自选 1').click()
  await watch('920185.BJ', '920185', '北交所', 2)
  await tab('持仓 2').click()
  await button('设置').first().click()
  await button('资料源').first().click()
  const sources = page.getByRole('region', { name: '行情与基础数据源' })
  await blockSource(sources, '北交所')
  await page.keyboard.press('Escape')
  await sources.waitFor({ state: 'hidden' })
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const calls = () => readFile(join(runtime.instance, 'listed-samples.jsonl'), 'utf8')
  let searches = 0
  page.on('request', (request) => {
    if (request.url().endsWith('/api/huohuo/security-search')) searches++
  })
  const edit = () => row('920185').first().getByRole('button', { name: '校正' }).click()
  const quantity = dialog.getByLabel('数量（股）')
  const reason = dialog.getByLabel('记录原因')
  await edit()
  await quantity.fill('90')
  await reason.fill('同步券商账户余额')
  await next.click()
  await dialog.getByText(/北交所名录暂时无法核对/).waitFor()
  assert.equal(searches, 1)
  await shot('clear-blocked')
  pass('从设置屏蔽北交所后，非零校正需要有效名录，原输入保留')
  const previous = await calls()
  for (const commit of [false, true]) {
    if (commit) {
      await edit()
      assert.equal(await quantity.inputValue(), '100')
      await reason.fill('同步券商账户余额')
    }
    await quantity.fill('0')
    assert.ok(await dialog.getByLabel('成本（元/股').isDisabled())
    await next.click()
    await dialog.getByText(/不新增卖出成交/).waitFor()
    assert.match(await dialog.innerText(), /100\s*→\s*0 股/)
    if (!commit) {
      await page.setViewportSize({ width: 390, height: 844 })
      await button('确认清零').waitFor()
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await shot('clear-mobile')
      await button('返回修改').click()
      await quantity.fill('50')
      assert.equal(await dialog.getByLabel('成本（元/股').inputValue(), '20')
      await cancel()
      await page.setViewportSize({ width: 1300, height: 900 })
    } else {
      await shot('clear-preview')
      await save('确认清零')
    }
  }
  await tab('持仓 1').waitFor()
  await row('920799').first().waitFor()
  pass('页面清零可返回、取消和确认，取消后原数量和成本仍在，确认只移除指定持仓')
  const prompt =
    '清零回放，已核对券商余额，把艾融软件持仓校正为零，确认时间是北京时间2026年12月21日9点30分'
  const expected = ['确认清零', '920799', '1,000 → 0 股', '不新增卖出成交', '2026-12-21 09:30:00']
  await chatRecord(prompt, expected, false)
  await open()
  await tab('持仓 1').click()
  assert.match(await row('920799').first().innerText(), /1,?000/)
  await chatRecord(prompt, expected, true)
  assert.equal(searches, 1)
  assert.equal(await calls(), previous)
  pass('聊天读取原持仓并原生确认，取消不写入。两种清零均未触发名录搜索或供应商请求')
  await page.reload()
}

async function verifyCleared() {
  await open()
  await tab('持仓 0').waitFor()
  await tab('自选 2').click()
  for (const code of ['920185', '81211']) await row(code).first().waitFor()
  await tab('操作记录').click()
  await row('830799').waitFor()
  assert.equal(await page.locator('table[data-records="trades"] tbody tr').count(), 1)
  await tab('修订历史').click()
  for (const [reason, quantity] of [
    ['同步券商账户余额', '100'],
    ['已核对券商余额', '1,000'],
  ]) {
    const correction = page.getByRole('row').filter({ hasText: reason })
    await correction.waitFor()
    assert.ok((await correction.innerText()).includes(quantity + ' → 0 股'))
  }
  await shot('clear-history')
  pass('两笔清零都保留校正历史、北交所和港股自选，只有原码买入一笔成交')
}
async function ledger() {
  if (!restart) {
    const trade = '记账回放，2025年9月30日买入艾融软件1000股，每股10元，费用5元，同步更新持仓'
    const expected = ['830799', '920799', '北交所 · 人民币', '暂不支持自动价格提醒']
    await chatRecord(trade, expected, false)
    await open()
    await tab('持仓 0').waitFor()
    await tab('操作记录').click()
    await page
      .getByText(/尚无已记录成交/)
      .first()
      .waitFor()
    pass('聊天核对原码、现码、币种和提醒范围，取消后无成交或持仓')
    await chatRecord(trade, expected, true)
    await chatRecord(
      '自选回放，关注比亚迪人民币柜台81211',
      ['81211', '香港 · 人民币柜台', '仅变更自选'],
      true,
    )
    await page.reload()
  }
  await open()
  await tab('持仓 1').click()
  await row('920799').first().waitFor()
  assert.match(await row('920799').first().innerText(), /1,?000/)
  await tab('操作记录').click()
  await row('830799').waitFor()
  assert.equal(await row('830799').count(), 1)
  await tab('自选 1').click()
  await row('81211')
    .getByText(/香港.*人民币/)
    .first()
    .waitFor()
  pass((restart ? '重启' : '刷新') + '后页面读到聊天保存的成交原码、当前持仓与人民币柜台自选')
  if (restart && process.argv.includes('--revise')) {
    await tab('操作记录').click()
    await row('830799').getByRole('button', { name: '查看与更正' }).click()
    await dialog.getByLabel('数量（股）').fill('1100')
    await dialog.getByLabel('记录原因').fill('复核原成交数量')
    await next.click()
    await dialog.getByText(/成交当时代码 830799.*现代码 920799/).waitFor()
    await save()
    await tab('修订历史').click()
    await row('830799')
      .getByText(/现代码 920799/)
      .waitFor()
    await row('830799').getByText('核对原记录与修订值').click()
    const pair = row('830799')
      .locator('dd')
      .filter({ hasText: /1,?000\s*→\s*1,?100/ })
    for (const width of [1300, 810, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await pair.scrollIntoViewIfNeeded()
      const readable = await pair.evaluate((element) => {
        const range = new Range()
        range.selectNodeContents(element)
        const lines = new Set([...range.getClientRects()].map((rect) => Math.floor(rect.y)))
        return lines.size === 1 && element.scrollWidth <= element.clientWidth + 1
      })
      assert.ok(readable, `修订前后数量应完整显示在同一行，窗口宽度 ${width}`)
      await shot('revised-' + width)
    }
    await page.setViewportSize({ width: 1300, height: 900 })
    await page.reload()
    await open()
    await tab('持仓 1').click()
    assert.match(await row('920799').first().innerText(), /1,?100/)
    pass('更正原码成交，修订历史保留原码、现代码与前后数量，刷新后持仓一致')
  }
}
try {
  page.setDefaultTimeout(8500)
  await enter()
  if (process.argv.includes('--clear')) {
    await clearHoldings()
    await verifyCleared()
  } else if (process.argv.includes('--cleared')) await verifyCleared()
  else if (fromChat) await ledger()
  else {
    await open()
    if (!restart) {
      await write()
      await page.reload()
      await open()
    }
    await verify()
  }
  assert.deepEqual(errors, [])
  const record = process.argv.includes('--clear')
    ? 'clear-checks'
    : process.argv.includes('--cleared')
      ? 'clear-restart'
      : (fromChat ? 'ledger-' : 'listed-') + (restart ? 'restart' : 'checks')
  await writeFile(
    join(out, record + '.json'),
    JSON.stringify(checks),
  )
} catch (e) {
  await shot('failed')
  console.error((await page.locator('body').innerText()).slice(-690))
  throw e
} finally {
  await browser.close()
}
