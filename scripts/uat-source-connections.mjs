/** Local smoke-skills --serve --sources. Verify controls, real native confirmations and restart. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import {
  openCoverage,
  sourceTab,
  connectionRow,
  expandConnection,
  connectionAction,
  checkSwitch,
  switchSource,
  selectSetting,
} from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const { browser, page, enter, button, errors } = await controlBrowser(out, {
  width: 1360,
  height: 910,
})
const samples = async () =>
  (await readFile(join(runtime.instance, 'samples.jsonl'), 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((row) => JSON.parse(row))
const restart = process.argv.includes('--after-restart')
const checks = []
const pass = (name) => {
  checks.push(name)
  console.log('通过', name)
}
const source = page.getByRole('region', { name: '行情与基础数据源' })
const card = (name) => connectionRow(source, name)
const dialog = page.locator('dialog[open]').last()
const click = (name, scope = dialog) => scope.getByRole('button', { name, exact: true }).click()
const shot = (name) => page.screenshot({ path: join(out, name + '.png') })
const secret = 'synthetic-' + randomUUID()
const leaks = []
page.on('response', async (response) => {
  if (!/\/api\/huohuo\/(data-plane|investment)/.test(new URL(response.url()).pathname)) return
  const text = await response.text().catch(() => '')
  if (text.includes(secret) || /PRIVATE-(?:RESPONSE|SUPPLIER)/.test(text))
    leaks.push('unexpected detail')
})
const settings = async () => {
  await button('设置').first().click()
  await page.getByRole('button', { name: '资料源', exact: true }).first().click()
  await source.getByRole('button', { name: '添加数据源' }).waitFor()
  await card('新浪/腾讯公开行情').waitFor()
  await source.getByText(/1\s*个委托等待重新绑定资料源/).waitFor()
}
const close = async () => {
  await page.keyboard.press('Escape')
  await source.waitFor({ state: 'hidden' })
}
const send = async (text) => {
  const editor = page.locator('[contenteditable=true]:visible').first()
  await editor.fill(text)
  await editor.press('Enter')
}
const answer = async (label) => {
  const option = page.getByText(label, { exact: true }).last()
  await option.click()
  const submit = page.getByRole('button', { name: /^提交/ }).last()
  if (await submit.isVisible()) await submit.click()
}
const routing = source.getByRole('combobox', { name: '取数偏好', exact: true })
const account = card('验证账户')
const sina = card('新浪/腾讯公开行情')
const token = card('凭据验证')
const add = async (adapter, name, retry = false) => {
  await sourceTab(page, '我的数据源')
  assert.equal(await card(name).count(), 0)
  await click('添加数据源', source)
  await selectSetting(dialog.getByRole('combobox', { name: '数据源', exact: true }), adapter)
  await dialog.getByLabel('连接名称').fill(name)
  if (retry) {
    await dialog.getByRole('spinbutton', { name: /优先级/ }).fill('76')
    await click('添加连接')
    await dialog.getByRole('alert').waitFor()
    assert.match(await dialog.getByRole('alert').innerText(), /保留原内容重试/)
  }
  await dialog.getByRole('spinbutton', { name: /优先级/ }).fill('77')
  await click('添加连接')
  if (retry) {
    await dialog.getByRole('alert').waitFor()
    assert.match(await dialog.getByRole('alert').innerText(), /保留原内容重试/)
    await shot('account-retry')
    await click('添加连接')
  }
  await card(name).waitFor()
}
async function retryAndConflict() {
  const url = '**/api/huohuo/data-plane-command'
  const attempts = []
  let initial
  const loseReceipt = async (route) => {
    const { command } = route.request().postDataJSON()
    if (command?.action !== 'add') return route.continue()
    if (command.priority === 76) {
      initial = command.request_id
      return route.abort()
    }
    const response = await route.fetch()
    assert.ok(response.ok())
    attempts.push([command.request_id, (await response.json()).result.connection_id])
    if (attempts.length === 1) return route.fulfill({ status: 503, json: {} })
    await route.fulfill({ response })
  }
  await page.route(url, loseReceipt)
  await add('baostock', '验证账户', true)
  await page.unroute(url, loseReceipt)
  assert.equal(attempts.length, 2)
  assert.ok(attempts[0].every(Boolean))
  assert.ok(initial && initial !== attempts[0][0])
  pass('请求没有到达服务端，改动优先级后使用新编号')
  assert.deepEqual(attempts[1], attempts[0])
  assert.equal(await account.count(), 1)
  pass('新增已经落库，首次响应丢失后重试沿用编号，只生成一个账户')
  await connectionAction(account, '编辑连接')
  const save = dialog.getByRole('button', { name: '保存设置' })
  const priority = dialog.getByRole('spinbutton', { name: /优先级/ })
  assert.ok(await save.isDisabled())
  await priority.fill('79')
  const concurrentEdit = async (route) => {
    const body = route.request().postDataJSON()
    const command = { ...body.command, priority: 78, request_id: randomUUID() }
    const newer = await route.fetch({ postData: { ...body, command } })
    assert.ok(newer.ok())
    await route.continue()
  }
  await page.route(url, concurrentEdit, { times: 1 })
  await save.click()
  await dialog.getByRole('alert').waitFor()
  assert.match(await dialog.getByRole('alert').innerText(), /载入最新设置会替换当前输入/)
  assert.equal(await priority.inputValue(), '79')
  assert.ok(await priority.evaluate((el) => el.readOnly))
  assert.equal(await save.count(), 0)
  await shot('account-conflict')
  await page.route('**/api/huohuo/data-plane', (route) => route.abort(), { times: 1 })
  await click('载入最新设置')
  await dialog.getByText('暂时无法载入最新设置，请重试。').waitFor()
  assert.equal(await priority.inputValue(), '79')
  assert.equal(await save.count(), 0)
  pass('重新载入失败仍保留草稿，不会写回旧值')
  await click('载入最新设置')
  await save.waitFor()
  assert.ok(await save.isDisabled())
  assert.equal(await priority.inputValue(), '78')
  await priority.fill('77')
  await save.click()
  await released()
  pass('原样保存不可用，编辑冲突保留草稿，手动载入新值后可以重新修改')
}
const released = async () => {
  await page.locator('dialog[open]').last().waitFor({ state: 'hidden' })
  await button('刷新数据源').waitFor()
}
async function settingsLayout() {
  const section = page.getByRole('region', { name: '资料源', exact: true })
  const tabs = section.getByRole('tab')
  assert.equal(await tabs.count(), 3)
  assert.ok(
    await tabs.evaluateAll((items) =>
      items.every((tab) => {
        const panel = document.getElementById(tab.getAttribute('aria-controls'))
        return (
          panel?.getAttribute('aria-labelledby') === tab.id &&
          panel.hidden === (tab.getAttribute('aria-selected') !== 'true')
        )
      }),
    ),
  )
  const before = await samples()
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  }
  await page.emulateMedia({ colorScheme: 'dark' })
  await resize(320, 720)
  await sina.waitFor()
  assert.ok(
    await section.evaluate(
      (node) =>
        node.scrollWidth <= node.clientWidth + 1 &&
        getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)',
    ),
  )
  assert.ok(
    await tabs.evaluateAll((items) => items.every((t) => t.scrollWidth <= t.clientWidth + 1)),
  )
  await shot('dark-compact')
  await connectionAction(sina, '使用范围')
  const field = dialog.getByRole('combobox', { name: '查询', exact: true })
  await field.waitFor()
  const initial = await field.getAttribute('value')
  await field.focus()
  await page.keyboard.press('ArrowDown')
  const menu = page.getByRole('listbox')
  await menu.waitFor()
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await field.evaluate((el) => document.activeElement === el))
  assert.equal(await field.getAttribute('value'), initial)
  await selectSetting(field, initial === 'deny' ? 'allow' : 'deny')
  const current = await field.getAttribute('value')
  const limit = dialog.getByRole('spinbutton', { name: '最多查询自然日' })
  await limit.fill('58')
  await dialog.locator('summary').first().click()
  const save = dialog.getByRole('button', { name: '保存使用范围' })
  assert.ok(
    await save.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return (
        r.bottom <= innerHeight &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      )
    }),
  )
  await resize(1360, 910)
  await field.waitFor()
  assert.equal(await field.getAttribute('value'), current)
  assert.equal(await limit.inputValue(), '58')
  assert.ok(
    await dialog
      .locator('summary')
      .first()
      .evaluate((node) => node.parentNode.open),
  )
  await click('取消')
  await connectionAction(sina, '使用范围')
  assert.equal(await field.getAttribute('value'), initial)
  assert.notEqual(await limit.inputValue(), '58')
  await click('取消')
  await page.emulateMedia({ colorScheme: 'light' })
  assert.deepEqual(await samples(), before)
  pass('320px 深色设置不裁切，键盘可退出列表，跨宽度不丢草稿，取消不保存且不检测')
}
async function coverage() {
  const before = await samples()
  await sourceTab(page, '产业链资料包')
  await button('更新 A 股基础清单').waitFor()
  await sourceTab(page, '我的数据源')
  await click('刷新数据源', source)
  await sina.waitFor()
  await sourceTab(page, '市场覆盖')
  const overview = source.getByRole('table', { name: '市场覆盖情况' })
  await overview.waitFor()
  for (const name of ['沪深', '北交所', '港股'])
    await overview.getByRole('columnheader', { name, exact: true }).waitFor()
  assert.equal(await overview.getByRole('rowheader').count(), 16)
  for (const kind of ['分钟行情', '板块成分'])
    await overview.getByRole('rowheader', { name: kind, exact: true }).waitFor()
  assert.equal(await routing.count(), 0)
  await shot('coverage')
  await openCoverage(source, '北交所', '证券名录')
  await source.getByText('实际来源 · 北交所', { exact: true }).waitFor()
  await openCoverage(source, '北交所', '日线行情')
  await source.getByText('实际来源 · 腾讯', { exact: true }).waitFor()
  await source.getByText('仅本地，可核对对话权限').waitFor()
  await openCoverage(source, '北交所', '公司资料')
  await source.getByText(/目前没有接入北交所的公司资料来源/).waitFor()
  await openCoverage(source, '港股', '证券名录')
  await source.getByText('实际来源 · 港交所', { exact: true }).waitFor()
  await openCoverage(source, '港股', '发行人对照')
  await source.getByText(/A\+H 联读需要核对/).waitFor()
  await source.getByText('实际来源 · 巨潮资讯', { exact: true }).waitFor()
  await openCoverage(source, '港股', '财务摘要')
  await source.getByText('实际来源 · 东方财富', { exact: true }).waitFor()
  await openCoverage(source, '港股', '港币柜台历史行情')
  await source.getByText('仅本地，可核对对话权限').waitFor()
  assert.equal(await routing.count(), 0)
  await openCoverage(source, '沪深', '实时快照')
  const row = source.getByRole('listitem').filter({ hasText: '实际来源 · 新浪' }).first()
  await row.scrollIntoViewIfNeeded()
  await click('检测', row)
  await dialog.getByText(/本次查询 600519/).waitFor()
  await shot('verify-confirm')
  await click('取消')
  assert.deepEqual(await samples(), before)
  pass('分市场查看、刷新和取消检测均无额外取数')
  await click('检测', row)
  await click('确认检测')
  await row.getByText(/^样本已验证/).waitFor()
  assert.equal((await samples()).length, before.length + 1)
  pass('单独检测一项，只访问选定报价一次')
  await click('使用范围', row)
  await dialog.locator('summary').filter({ hasText: '高级设置' }).click()
  for (const key of ['保存必要依据', '保存计算结果'])
    await selectSetting(dialog.getByRole('combobox', { name: key, exact: true }), 'allow')
  await click('保存使用范围')
  await released()
  await row.getByText(/^需重新检测/).waitFor()
  pass('修改使用范围后旧样本失效')
}
async function create() {
  await retryAndConflict()
  await switchSource(account, true)
  await checkSwitch(account, true)
  await sourceTab(page, '市场覆盖')
  await openCoverage(source, '沪深', '日线行情')
  await selectSetting(routing, 'only')
  await source.getByRole('checkbox', { name: '验证账户' }).check()
  await click('保存偏好', source)
  await source.getByText('偏好已保存，下一次查询生效。').waitFor()
  await sourceTab(page, '我的数据源')
  await connectionAction(account, '移除连接')
  await dialog.getByText(/仍被以下取数偏好使用/).waitFor()
  await click('核对移除方案')
  await dialog.getByText(/一起解除 1 项取数偏好/).waitFor()
  await click('取消')
  await account.waitFor()
  pass('指定来源的账户可预览一起解除偏好，取消保留原设置')
  await add('tushare_pro', '凭据验证')
  await connectionAction(token, '配置凭据')
  await dialog.locator('input[type=password]').fill(secret)
  await click('保存配置')
  await released()
  await switchSource(token, true)
  await checkSwitch(token, true)
  await connectionAction(token, '测试连接')
  await click('确认检测')
  await source.getByRole('status').filter({ hasText: '检测失败' }).waitFor()
  await connectionAction(token, '配置凭据')
  await dialog.getByText(/已保存密钥/).waitFor()
  assert.equal(await dialog.locator('input[type=password]').inputValue(), '')
  await click('清除已保存凭据')
  await click('确认清除')
  await released()
  await token.getByText('待配置凭据').waitFor()
  await token.getByRole('button', { name: '配置凭据' }).waitFor()
  assert.equal(await token.getByRole('switch').count(), 0)
  assert.deepEqual(leaks, [])
  assert.equal((await samples()).filter((r) => r.source === 'tushare').length, 1)
  pass('安全配置、合成失败、密钥不回显、清除并停用')
  await connectionAction(token, '移除连接')
  await click('取消')
  await token.waitFor()
  await connectionAction(token, '移除连接')
  await click('核对移除方案')
  await click('确认处理并移除')
  await dialog.getByText('已移除连接和本机凭据', { exact: true }).waitFor()
  await click('完成')
  await token.waitFor({ state: 'detached' })
  pass('无引用连接可取消或确认移除')
}
async function chat() {
  await send('回放读取连接')
  await page.getByText('回放已读到验证账户，已启用，优先级 77', { exact: false }).first().waitFor()
  pass('聊天读到设置中刚添加的账户和优先级')
  const count = (await samples()).length
  await send('回放检测样本')
  await page
    .getByText(/可能分页并消耗额度/)
    .last()
    .waitFor()
  await answer('取消')
  await page.getByText('回放已取消操作', { exact: false }).first().waitFor()
  assert.equal((await samples()).length, count)
  pass('聊天检测须原生确认，取消不请求')
  await send('回放重新检测样本')
  await page
    .getByText(/可能分页并消耗额度/)
    .last()
    .waitFor()
  await answer('确认执行')
  await page.getByText('回放已验证行情样本', { exact: false }).first().waitFor()
  assert.equal((await samples()).length, count + 1)
  pass('聊天确认后只核对本次样本')
  await send('回放停用验证账户')
  await page
    .getByText(/停用会丢弃在途结果/)
    .last()
    .waitFor()
  await answer('确认执行')
  await page.getByText('回放已停用验证账户', { exact: false }).first().waitFor()
  await settings()
  await checkSwitch(account, false)
  await connectionAction(account, '移除连接')
  await dialog.getByText(/仍被以下取数偏好使用/).waitFor()
  await click('取消')
  await checkSwitch(account, false)
  await checkSwitch(sina, true)
  await sourceTab(page, '市场覆盖')
  await openCoverage(source, '沪深', '实时快照')
  await source.getByText(/^样本已验证/).waitFor()
  pass('聊天原生确认停用后，设置即时可见')
}
async function blockFromChat() {
  const release = (name) => source.getByRole('button', { name: '解除屏蔽' + name, exact: true })
  await send('取消批量屏蔽来源回放')
  await page
    .getByText(/屏蔽巨潮资讯、财联社？/)
    .last()
    .waitFor()
  await answer('取消')
  await page.getByText('回放已取消批量屏蔽', { exact: false }).first().waitFor()
  await settings()
  await source.getByRole('button', { name: '屏蔽指定来源', exact: true }).waitFor()
  await close()
  await send('确认批量屏蔽来源回放')
  await page
    .getByText(/屏蔽巨潮资讯、财联社？/)
    .last()
    .waitFor()
  await answer('确认执行')
  await page.getByText('回放已屏蔽两个来源', { exact: false }).first().waitFor()
  await settings()
  await release('巨潮资讯').waitFor()
  await release('财联社').waitFor()
  await release('巨潮资讯').click()
  await release('巨潮资讯').waitFor({ state: 'detached' })
  await release('财联社').waitFor()
  await close()
  pass('聊天取消不写入，确认后设置读到两个来源，只解除巨潮资讯')
}
async function mobile() {
  await sourceTab(page, '我的数据源')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForFunction(() => innerWidth === 390 && !!document.querySelector('[role=dialog]'))
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  await expandConnection(account)
  await account.getByRole('button', { name: '编辑连接' }).scrollIntoViewIfNeeded()
  assert.ok(await source.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await shot('mobile-account')
  await connectionAction(sina, '使用范围')
  await dialog.getByRole('region', { name: '适用范围', exact: true }).waitFor()
  assert.ok(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await shot('mobile-scope')
  await click('取消')
  await page.setViewportSize({ width: 1360, height: 910 })
  pass('390px 宽度下连接列表和范围表单可用')
}
async function waitingTasks() {
  await button('我的委托').first().click()
  await page
    .getByRole('list', { name: '委托列表' })
    .getByRole('button', { name: '选择资料源' })
    .first()
    .waitFor()
  await shot('waiting-mandate')
  pass('设置与委托显示同一条等待绑定的到价提醒')
  await button('验证与演进').first().click()
  const summary = page.locator('summary').filter({ hasText: '系统运行与记录' })
  await summary.getByText(/后台验证.*等待加入策略/).waitFor()
  assert.doesNotMatch(await summary.innerText(), /已开启|下次/)
  await summary.click()
  await page.getByText(/目前没有可验证的策略/).waitFor()
  await button('关闭后台验证').click()
  await dialog.getByRole('button', { name: '确认关闭后台验证' }).waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
  await shot('stop-preview')
  await click('暂不执行')
  await summary.getByText(/后台验证.*等待加入策略/).waitFor()
  pass('后台计划内外状态一致，可预览关闭计划并取消')
  await button('关闭后台验证').click()
  await click('确认关闭后台验证')
  await summary.getByText('后台验证已关闭').waitFor()
  await page.reload()
  await button('验证与演进').first().click()
  await summary.getByText('后台验证已关闭').waitFor()
  pass('未绑定的原计划仍能关闭，刷新后保持关闭')
}
async function main() {
  await enter()
  page.setDefaultTimeout(12000)
  await settings()
  if (restart) {
    await source.getByRole('button', { name: '解除屏蔽财联社', exact: true }).waitFor()
    assert.equal(
      await source.getByRole('button', { name: '解除屏蔽巨潮资讯', exact: true }).count(),
      0,
    )
    pass('重启保留聊天批量屏蔽和页面单独解除的结果')
    assert.equal(await token.count(), 0)
    await checkSwitch(account, false)
    await sourceTab(page, '市场覆盖')
    await openCoverage(source, '沪深', '日线行情')
    assert.equal(await routing.getAttribute('value'), 'only')
    await openCoverage(source, '沪深', '实时快照')
    await source.getByText(/^样本已验证/).waitFor()
    pass('重启后账户、偏好、检测历史与移除结果一致')
    await mobile()
    await close()
    await button('持仓与自选').first().click()
    await button('保存本次估值').waitFor()
    const holding = page.getByRole('row').filter({ hasText: '600519' })
    await holding.getByText('新浪财经 · SSE:600519', { exact: true }).waitFor()
    for (const value of ['10.00', '25.00%', '100.00%', '42.86%'])
      assert.ok((await holding.innerText()).includes(value))
    await button('保存本次估值').click()
    await page.getByText('本次估值已保存', { exact: true }).waitFor()
    await shot('saved-valuation')
    await click('刷新估值', page)
    await button('保存本次估值').waitFor()
    pass('重启后范围仍生效，显式保存本次持仓估值')
    await button('验证与演进').first().click()
    await page
      .locator('summary')
      .filter({ hasText: '系统运行与记录' })
      .getByText('后台验证已关闭')
      .waitFor()
    pass('重启未恢复已关闭的后台计划')
  } else {
    await settingsLayout()
    await coverage()
    await create()
    await page.reload()
    await settings()
    await checkSwitch(account, true)
    await sourceTab(page, '市场覆盖')
    await openCoverage(source, '沪深', '日线行情')
    assert.equal(await routing.getAttribute('value'), 'only')
    await routing.scrollIntoViewIfNeeded()
    await shot('desktop-routing')
    pass('刷新后账户、优先级和仅用偏好持久化')
    await close()
    await chat()
    await mobile()
    await close()
    await blockFromChat()
    await waitingTasks()
  }
  assert.deepEqual(leaks, [])
  assert.deepEqual(errors, [])
  await writeFile(
    join(out, restart ? 'restart-checks.json' : 'checks.json'),
    JSON.stringify(checks, null, 2),
  )
}
try {
  await main()
} catch (e) {
  if (!(await page.locator('input[type=password]').count())) await shot('failure')
  console.error(
    String(e.message)
      .replace(/token=[^ ]+/g, '[redacted]')
      .slice(0, 580),
  )
  process.exitCode = 1
} finally {
  await browser.close()
}
