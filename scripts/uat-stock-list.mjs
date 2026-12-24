/** Run against a fresh smoke-skills --serve --stock-list fixture, then its restart. */
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { blockSource } from './uat-source-controls.mjs'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/stock-list')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const suggestionCount = async () =>
  (await readFile(join(runtime.instance, 'listed-samples.jsonl'), 'utf8'))
    .split('\n').filter(Boolean).filter(line => JSON.parse(line)[0] === 'suggestion').length
const { browser, page, button, enter, errors } = await controlBrowser(out, {
  width: 1360,
  height: 910,
})
const checks = []
const restart = process.argv.includes('--after-restart')
const screenshot = (name) => page.screenshot({ path: join(out, name + '.png') })
const pass = (label) => {
  checks.push(label)
  console.log(label)
}
const query =
  '帮我看一下中国铀业、睿智医药、影石创新、奥比中光、长鑫科技、贝特瑞和腾讯控股，最近有什么变化？'
const codes = ['001280', '300149', '688775', '688322', '688825', '920185', '00700']
const { send, newChat, choose } = stockListControls(page, button)
async function checkWidth() {
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  )
}
async function close() {
  const dialog = page.locator('dialog[open]').first()
  await dialog.locator('header > button').first().click()
  if (await button('放弃并关闭').isVisible()) await button('放弃并关闭').click()
  await dialog.waitFor({ state: 'hidden' })
}
async function blockDirectory(name) {
  const sources = page.getByRole('region', { name: '行情与基础数据源' })
  await button('设置').first().click()
  await button('资料源').first().click()
  await blockSource(sources, name)
  await page.keyboard.press('Escape')
  await sources.waitFor({ state: 'hidden' })
}
async function submitOption(label) {
  await page.getByText(label,{exact:true}).first().click()
  await page.getByRole('button',{name:/^提交/}).last().click()
}
async function pickerSetup() {
  await blockDirectory('北交所')
  await button('添加持仓').first().click()
  const editor=page.getByRole('dialog',{name:'添加持仓',exact:true})
  const input=editor.getByRole('combobox',{name:'证券名称或代码'})
  const amount=editor.getByRole('spinbutton',{name:/^数量/})
  await amount.fill('373')
  await input.fill('920185.BJ')
  await button('去配置').waitFor()
  await screenshot('picker-blocked')
  await button('去配置').click()
  const setup=page.getByRole('dialog',{name:'证券名录设置'})
  await setup.getByRole('button',{name:'使用范围'}).click()
  const rights=page.getByRole('dialog',{name:/^使用范围/})
  await rights.getByRole('combobox',{name:'核对证券身份'}).waitFor()
  assert.equal(await page.locator('dialog[open]').count(),2)
  await rights.getByRole('button',{name:'取消',exact:true}).click()
  await setup.getByRole('switch',{name:'北交所',exact:true}).click()
  await setup.getByText('北交所 已恢复',{exact:true}).waitFor()
  await setup.getByRole('button',{name:'返回搜索'}).click()
  await editor.getByRole('option').filter({hasText:'920185'}).first().waitFor()
  assert.equal(await input.inputValue(),'920185.BJ')
  assert.equal(await amount.inputValue(),'373')
  assert.equal(await button('确认保存').count(),0)
  await screenshot('picker-after')
  await close()
  pass('从持仓直达北交所设置，返回后保留原代码和数量，重新展开候选，不提交持仓')
}
async function chatSetup() {
  await blockDirectory('沪深交易所')
  await newChat()
  await send('帮我对比一下股票001280、00700的财报')
  await page.getByText(/沪深证券名录已停用.*001280/).first().waitFor()
  await button('去配置').waitFor()
  await screenshot('unavailable')
  await submitOption('先看其他证券')
  await choose('00700',true)
  await page.getByText('受控回放已确认 1 只，00700。待核对 1 只。').first().waitFor()
  pass('停用沪深名录后只跳过受影响项，剩下的港股仍能确认')
  await newChat()
  await send('帮我对比一下股票001280、688775、00700的财报')
  await page.getByText(/沪深证券名录已停用.*001280.*688775/).first().waitFor()
  await submitOption('重新匹配')
  await page.getByText(/名录仍需配置.*001280.*688775/).first().waitFor()
  assert.equal(await page.getByText(/^股票 · .* · 00700 · /).count(),0)
  pass('未改设置就要求重新匹配时，仍列出受影响的股票，不能静默跳过')
  assert.equal(await button('去配置').count(),1)
  await button('去配置').click()
  const setup=page.getByRole('dialog',{name:'证券名录设置'})
  const toggle=setup.getByRole('switch',{name:'沪深交易所',exact:true})
  assert.equal(await toggle.getAttribute('aria-checked'),'false')
  assert.equal(await setup.getByRole('switch',{name:'港交所'}).count(),0)
  await screenshot('directory-setup')
  await toggle.click()
  await setup.getByText('沪深交易所 已恢复',{exact:true}).waitFor()
  await setup.getByRole('button',{name:'返回确认'}).click()
  await submitOption('重新匹配')
  await choose('001280')
  await choose('688775')
  await choose('00700',true)
  await page.getByText('受控回放已确认 3 只，001280、688775、00700。待核对 0 只。').first().waitFor()
  pass('同一停用来源只提示一次，就地恢复，原名单重新匹配并逐只确认')
}
async function afterRestart() {
  await page
    .getByRole('list', { name: '最近对话' })
    .locator('li button')
    .filter({ hasText: '多股确认回放' })
    .first()
    .click()
  const active = page.locator('[data-huohuo-conversation][data-history-loading="false"]')
  await active
    .getByText('受控回放已确认 5 只，' + codes.slice(0, 5).join('、') + '。待核对 0 只。')
    .first()
    .waitFor()
  await active.locator('[contenteditable="true"]:visible').first().waitFor()
  await send(
    '帮我看下我的持仓：中国铀业、睿智医药、影石创新、奥比中光、长鑫科技、贝特瑞，最近 5 个交易日走势怎么样？',
  )
  await page
    .getByText(/^股票 · 贝特瑞 · 920185 · 北交所/)
    .first()
    .waitFor()
  await screenshot('restart-one')
  await choose('920185', true)
  await active
    .getByText('受控回放已确认 6 只，' + codes.slice(0, 6).join('、') + '。待核对 0 只。')
    .first()
    .waitFor()
  pass('重启后原五股确认有效，只追问新增的贝特瑞')
}
async function mainFlow() {
  await send(query)
  for (const [i, code] of codes.entries()) {
    await page
      .getByText(new RegExp('^股票 · .* · ' + code + ' · '))
      .first()
      .waitFor()
    if (i === 0) await screenshot('seven-start')
    if (i === 6) await screenshot('seven-hongkong')
    await choose(code, i === 6)
  }
  const confirmation = '受控回放已确认 7 只，' + codes.join('、') + '。待核对 0 只。'
  await page.getByText(confirmation).first().waitFor()
  await page.getByText('正在处理', { exact: true }).first().waitFor({ state: 'hidden' })
  const session = await page
    .locator('[data-huohuo-conversation]')
    .getAttribute('data-huohuo-session')
  assert.ok(session)
  await page.reload()
  await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  const active = page.locator(
    '[data-huohuo-session="' + session + '"][data-history-loading="false"]',
  )
  await page
    .getByRole('list', { name: '最近对话' })
    .locator('li button')
    .filter({ hasText: '多股确认回放' })
    .first()
    .click()
  await active.getByText(confirmation).first().waitFor()
  await active.locator('[contenteditable="true"]:visible').first().waitFor()
  pass('七股逐项选择，确认顺序及刷新后历史')
  await send(query.replace('，最近', '、平安，最近'))
  await active.getByText(query.replace('，最近', '、平安，最近'), { exact: true }).first().waitFor()
  await page
    .getByText(/^股票 · 平安银行/)
    .first()
    .waitFor()
  await page
    .getByText(/^股票 · 中国平安/)
    .first()
    .waitFor()
  await choose('601318', true)
  await page
    .getByText(/受控回放已确认 8 只/)
    .first()
    .waitFor()
  pass('新增歧义项只问平安，原七只继续有效')
  assert.equal(await suggestionCount(), 0, '聊天里的名单不得用作外部联想词')
  await button('持仓与自选').first().click()
  await page
    .getByText(/尚无本地投资记录/)
    .first()
    .waitFor()
  await button('添加持仓').first().click()
  const dialog = page.getByRole('dialog')
  const input = dialog.getByRole('combobox', { name: '证券名称或代码' })
  await input.fill('奥比中光-W')
  const star = page.getByRole('option').filter({ hasText: '688322' })
  await star.waitFor()
  await star.click()
  await dialog
    .getByText(/688322.*沪市/)
    .first()
    .waitFor()
  await close()
  pass('持仓页简称与后缀命中同一沪市股票，未写入持仓')
  await pickerSetup()
  await page.getByRole('tab', { name: '自选 0' }).click()
  await button('添加自选').first().click()
  for (const [text, code, label] of [
    ['835185', '920185', '北交所'],
    ['1211.HK', '01211', '香港 · 港币'],
    ['00700', '00700', '香港 · 港币'],
  ]) {
    await input.fill(text)
    const row = page.getByRole('option').filter({ hasText: code + ' · 股票' }).first()
    await row.waitFor()
    assert.ok((await row.innerText()).includes(label))
    await row.click()
    await dialog.getByText(code + ' · 股票 · ' + label, { exact: false }).first().waitFor()
    assert.ok(await button('下一步：核对影响').isEnabled())
  }
  await screenshot('watchlist-candidate')
  await input.fill('未知样本')
  await dialog.getByText(/港股中文简称可能不全.*补充证券代码/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: '重试' }).count(), 0)
  await input.fill('00700')
  await page.getByRole('option').filter({ hasText: '00700' }).first().waitFor()
  pass('中文简称覆盖不完整时提示补充代码，输入香港柜台代码可继续查找')
  await input.fill('目录异常')
  await button('重试').first().waitFor()
  assert.equal(await button('去配置').count(),0)
  await button('重试').first().click()
  await button('重试').first().waitFor()
  await input.fill('影石创新')
  await page.getByRole('option').filter({ hasText: '688775' }).waitFor()
  await close()
  pass('自选页核对北交所旧码与港股，目录失败后可恢复')
  const formLookups = await suggestionCount()
  assert.ok(formLookups > 0, '独立搜索框仍可请求外部联想')
  await chatSetup()
  await newChat()
  await send('帮我看下影石创新、00700、未知样本、1211.HK、920185.BJ、300149，最近 5 天内有回购吗？')
  await choose('688775', false)
  await choose('00700', false)
  await page
    .getByText(/未知样本.*还需要核对/)
    .first()
    .waitFor()
  await screenshot('unresolved')
  await page.getByText('暂时跳过', { exact: true }).first().click()
  await choose('01211', false)
  await choose('920185', false)
  await choose('300149', true)
  await page
    .getByText('受控回放已确认 5 只，688775、00700、01211、920185、300149。待核对 1 只。')
    .first()
    .waitFor()
  pass('恢复名录后混合名称、后缀和代码，跳过待核对项，回购条件不进名单，其余五项保存')
  await newChat()
  await send('帮我看一下比亚迪电子、比亚迪，最近有什么变化？')
  await choose('00285', false)
  await page
    .getByText(/^股票 · .* · 01211 · 香港 · 港币/)
    .first()
    .waitFor()
  await page
    .getByText(/^股票 · .* · 002594 · 深市/)
    .first()
    .waitFor()
  assert.equal(await page.getByText(/^股票 · .* · 00285 · /).count(), 0)
  await screenshot('byd-issuer')
  await choose('002594')
  await page.getByText('核对两地披露',{exact:true}).waitFor()
  await screenshot('byd-scope')
  await submitOption('只看所选市场')
  await page.getByText('受控回放已确认 2 只，00285、002594。待核对 0 只。').first().waitFor()
  pass('比亚迪电子与比亚迪依次确认，子公司未混入 A 股和 H 股选项')
  await newChat()
  await send('帮我分析股票中国铀业（001280）、平安银行 601318、影石创新')
  await choose('001280', false)
  await page
    .getByText(/名称与代码对应不同对象/)
    .first()
    .waitFor()
  await choose('601318', false)
  await choose('688775', true)
  await page
    .getByText('受控回放已确认 3 只，001280、601318、688775。待核对 0 只。')
    .first()
    .waitFor()
  pass('括号中代码与同名合并，名称代码冲突只确认一项')
  for (const [question, count] of [
    ['帮我对比一下中国铀业、睿智医药、影石创新的财报', 3],
    ['帮我看看001280、300149股价怎么样', 2],
  ]) {
    await newChat()
    await send(question)
    for (const [i, code] of codes.slice(0, count).entries()) {
      await page.getByText(new RegExp('^股票 · .* · ' + code + ' · ')).first().waitFor()
      if (i === count - 1) await screenshot('native-' + count)
      await choose(code, i === count - 1)
    }
    await page.getByText('受控回放已确认 ' + count + ' 只，' + codes.slice(0, count).join('、') + '。待核对 0 只。').first().waitFor()
    pass(question + '，逐项确认完整且顺序正确')
  }
  for (const text of ['请核对我保存的公告，看看原文', '看看年报，核对营收']) {
    await newChat()
    await send(text)
    await page.getByText('未收到本轮确认结果', { exact: true }).first().waitFor()
  }
  pass('回看已保存公告、核对年报不触发证券确认')
  await newChat()
  await send('帮我核对影石创新、奥比中光的公告，看看上次的研究对不对')
  await choose('688775', false)
  await screenshot('review-stock-list')
  await choose('688322', true)
  await page.getByText('受控回放已确认 2 只，688775、688322。待核对 0 只。').first().waitFor()
  pass('真实名单带历史追问时仍逐只确认影石创新与奥比中光')
  await newChat()
  await page.setViewportSize({ width: 390, height: 844 })
  await send('帮我看下我的持仓：中国铀业、睿智医药、影石创新、奥比中光、长鑫科技')
  for (const [i, code] of codes.slice(0, 5).entries()) {
    await page
      .getByText(new RegExp('^股票 · .* · ' + code + ' · '))
      .first()
      .waitFor()
    await checkWidth()
    if (i === 2) await screenshot('five-mobile')
    await choose(code, i === 4)
  }
  await page
    .getByText('受控回放已确认 5 只，' + codes.slice(0, 5).join('、') + '。待核对 0 只。')
    .first()
    .waitFor()
  await checkWidth()
  pass('390 像素窄屏五股逐项确认，未横向溢出')
  assert.equal(await suggestionCount(), formLookups)
  pass('只有持仓与自选搜索框触发证券联想，聊天解析没有发送关键词')
}
try {
  page.setDefaultTimeout(12500)
  await enter()
  pass('当前进程认证入口加载，刷新后可用')
  await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  if (restart) await afterRestart()
  else await mainFlow()
  assert.deepEqual(errors, [])
} catch (error) {
  await screenshot('failed')
  console.error((await page.locator('body').innerText()).slice(-680))
  throw error
} finally {
  await browser.close()
  const name = restart ? 'stock-list-restart-checks.json' : 'stock-list-checks.json'
  await writeFile(join(out, name), JSON.stringify({ checks, errors }, null, 2))
}
