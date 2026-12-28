// 使用独立的 smoke-skills --serve --strategy 或 --serve --business --activity 实例。
// HUOHUO_SMOKE_OUT 指向对应目录，运行本脚本时加 --strategy 或 --activity。
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'

const mode = process.argv[2]
assert.ok(['--activity', '--strategy'].includes(mode))
const out = resolve(process.env.HUOHUO_SMOKE_OUT || 'artifacts/skills-smoke')
const { browser, page, errors, enter, button, origin } = await controlBrowser(out, {
  width: 1366,
  height: 920,
})
const action = (root, name) => root.getByRole('button', { name, exact: true })
const choose = async (trigger, name) => {
  await trigger.click()
  await page.getByRole('option', { name, exact: true }).click()
}
const pass = (name) => console.log('passed', name)
page.setDefaultTimeout(10000)

async function strategy() {
  const commands = []
  await page.route('**/api/huohuo/strategy-command', (route) => {
    const body = route.request().postDataJSON()
    commands.push(body)
    return body.operation === 'prepare' ? route.continue() : route.abort()
  })
  await button('验证与演进').click()
  await page.locator('summary').filter({ hasText: '系统运行与记录' }).click()
  await button('后台设置').click()
  const dialog = page.getByRole('dialog', { name: '更新后台计划' })
  const days = dialog.getByRole('spinbutton', { name: /回测间隔/ })
  const sample = dialog.getByRole('spinbutton', { name: /回测样本长度/ })
  await days.fill('14')
  await sample.clear()
  assert.equal(await sample.inputValue(), '')
  await button('预览后台约定').click()
  assert.equal(commands.length, 0)
  await sample.fill('180')
  await button('预览后台约定').click()
  const back = button('返回修改')
  await back.waitFor()
  assert.equal(await sample.isVisible(), false)
  await back.click()
  assert.equal(await days.inputValue(), '14')
  assert.equal(await sample.inputValue(), '180')
  assert.ok(await sample.evaluate((node) => node === document.activeElement))
  await sample.fill('90')
  await button('预览后台约定').click()
  await back.waitFor()
  assert.deepEqual(
    commands.map((c) => [c.operation, c.payload.retest_days, c.payload.lookback_days]),
    [
      ['prepare', 14, 180],
      ['prepare', 14, 90],
    ],
  )
  assert.notEqual(commands[0].request_key, commands[1].request_key)
  await button('暂不执行').click()
  pass('空白不能提交，返回保留两项草稿，修改后重新预览')

  await button('白酒动量候选').click()
  const top = page.locator('dialog[open]').last()
  await action(top, '更多操作').click()
  await action(top.locator('[data-menu-panel]'), '运行回测').click()
  const start = top.locator('button[aria-haspopup="dialog"]').first()
  const day = (await start.innerText()).endsWith('-01') ? '2' : '1'
  await start.click()
  await action(page.getByRole('dialog', { name: '选择日期', exact: true }), day).click()
  const chosen = await start.innerText()
  await button('预览回测范围').click()
  await back.click()
  assert.equal(await start.innerText(), chosen)
  assert.ok(await start.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await action(top, '跟踪设置').click()
  const update = top.getByRole('checkbox', { name: '自动更新策略研究持仓' })
  await update.click()
  const checked = await update.isChecked()
  await button('预览调整').click()
  await back.click()
  assert.equal(await update.isChecked(), checked)
  assert.ok(await update.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await top.waitFor({ state: 'hidden' })
  pass('回测日期和跟踪设置返回后保留修改，键盘焦点回到编辑位置')

  await button('新增策略').click()
  const create = page.getByRole('dialog', { name: '保存策略' })
  await create.getByLabel('策略名称').fill('预览与返回')
  await create.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
  await create.getByRole('option').filter({ hasText: '贵州茅台' }).click()
  const period = create.getByRole('spinbutton').first()
  await period.clear()
  assert.equal(await period.inputValue(), '')
  await period.fill('6')
  await create.getByLabel('研究假设').fill('比较快慢均线交叉后的趋势')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 360, height: 740 })
  await button('预览策略').click()
  await back.waitFor()
  assert.ok(await create.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await back.click()
  assert.equal(await period.inputValue(), '6')
  assert.equal(await create.getByLabel('策略名称').inputValue(), '预览与返回')
  assert.equal(await create.getByLabel('研究假设').inputValue(), '比较快慢均线交叉后的趋势')
  await button('预览策略').click()
  await button('暂不执行').click()
  assert.ok(commands.every((c) => c.operation === 'prepare'))
  pass('窄屏保留策略名称、证券、参数与研究假设，取消不执行')
}

async function composer() {
  await button('添加引用或资料').click()
  await page.getByRole('menuitem', { name: /引用委托/ }).click()
  const picker = page.getByRole('dialog', { name: '引用委托' })
  await picker.getByRole('option').first().waitFor()
  const input = picker.getByRole('combobox')
  for (const init of [
    { isComposing: true, keyCode: 13 },
    { isComposing: false, keyCode: 229 },
  ]) {
    const handled = await input.evaluate(
      (node, props) =>
        !node.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
            ...props,
          }),
        ),
      init,
    )
    assert.equal(handled, false)
    assert.ok(await picker.isVisible())
  }
  await input.press('Enter')
  await picker.waitFor({ state: 'hidden' })
  pass('中文组词和 229 回车不选中委托，普通回车仍可选中')
}

async function attention() {
  await page.getByRole('button', { name: /^动态/ }).first().click()
  const rows = page.locator('[data-attention-id]')
  await rows.nth(1).waitFor()
  // 暂缓待办读取，避免仅凭按钮变灰把其他请求当作刷新成功。
  const hold = Promise.withResolvers()
  const checking = page.waitForRequest('**/api/huohuo/notification-attention', { timeout: 2000 })
  await page.route(
    '**/api/huohuo/notification-attention',
    async (route) => {
      await hold.promise
      await route.continue()
    },
    { times: 1 },
  )
  const refresh = button('刷新动态')
  await refresh.click()
  try {
    await checking
    assert.equal(await refresh.getAttribute('aria-busy'), 'true')
  } finally {
    hold.resolve()
  }
  await page.locator('button[aria-busy=false]').filter({ hasText: '刷新动态' }).waitFor()
  const first = rows.first(),
    second = rows.nth(1)
  await action(first, '忽略此项').click()
  assert.ok(await action(second, '查看记录').isEnabled())
  await action(second, '忽略此项').click()
  await action(second, '取消').click()
  assert.ok(await action(first, '确认忽略').isEnabled())
  await action(first, '取消').click()
  const replies = [Promise.withResolvers(), Promise.withResolvers()]
  let sent = 0
  await page.route('**/api/huohuo/notification-attention-command', async (route) => {
    const current = replies[sent++]
    await current.promise
    await route.fulfill({ status: 503, json: { detail: '受控失败' } })
  })
  try {
    await action(first, '1 小时后提醒').click()
    await action(second, '1 小时后提醒').click()
    await action(second, '正在设置…').waitFor()
    replies[1].resolve()
    await second.getByRole('alert').waitFor()
    assert.ok(await action(first, '正在设置…').isDisabled())
    assert.ok(await action(second, '1 小时后提醒').isEnabled())
    replies[0].resolve()
    await first.getByRole('alert').waitFor()
    assert.equal(sent, 2)
  } finally {
    for (const reply of replies) reply.resolve()
  }
  pass('刷新包含待办，两条并发请求逆序结束，确认、等待与失败互不覆盖')
}

async function notifications() {
  await button('提醒方式').click()
  const attempts = []
  await page.route('**/api/huohuo/notification-test-command', async (route) => {
    const body = route.request().postDataJSON()
    attempts.push(body)
    // 只允许应用内核对与取消到达本次测试侧车，发送请求一律拦截。
    if (body.operation === 'prepare' && body.channel === 'app' && attempts.length > 1)
      return route.continue()
    if (body.operation === 'inspect' || body.operation === 'cancel') return route.continue()
    await route.fulfill({ status: 503, json: { detail: '受控超时' } })
  })
  await button('测试应用内提醒').click()
  await button('重试核对').click()
  const send = button('确认发送一条测试提醒')
  await send.waitFor()
  assert.deepEqual(
    attempts.map((row) => row.operation),
    ['prepare', 'prepare'],
  )
  assert.equal(attempts[0].request_key, attempts[1].request_key)
  assert.deepEqual(attempts[0], attempts[1])
  await send.click()
  await button('核对测试结果').click()
  await page.getByText(/发送状态待核对，请使用/).waitFor()
  assert.deepEqual(
    attempts.map((row) => row.operation),
    ['prepare', 'prepare', 'send', 'inspect'],
  )
  assert.equal(attempts[2].test_id, attempts[3].test_id)
  assert.equal(await send.count(), 0)
  assert.equal(await button('重试核对').count(), 0)
  await button('完成').click()
  pass('重试核对沿用请求标识，不自动发送；模拟发送超时后只能核对结果')
}

async function pagination() {
  await button('我的委托').click()
  await button('一次性研究').click()
  const list = page.getByRole('region', { name: '一次性研究记录' })
  const nav = page.getByRole('navigation', { name: /研究记录翻页/ })
  await list.getByRole('row').nth(1).waitFor()
  assert.equal(await nav.count(), 0)
  // 将验收库中已有的「已完成」记录拆成两页，覆盖首页、末页和切回单页。
  const cursor = crypto.randomUUID()
  let lastPage
  await page.route('**/api/huohuo/executions?*', async (route) => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('status') !== 'succeeded') return route.continue()
    if (query.get('before') === cursor) return route.fulfill({ json: lastPage })
    const response = await route.fetch()
    const data = await response.json()
    lastPage = { ...data, executions: data.executions.slice(2), has_more: false, next_cursor: null }
    await route.fulfill({
      response,
      json: {
        ...data,
        executions: data.executions.slice(0, 2),
        has_more: true,
        next_cursor: cursor,
      },
    })
  })
  await action(list, '已完成').click()
  await nav.first().getByText('第 1 页 · 本页 2 条').waitFor()
  assert.equal(await nav.count(), 2)
  assert.ok(await action(nav.first(), '上一页').isDisabled())
  await action(nav.first(), '下一页').click()
  await nav.last().getByText('第 2 页 · 本页 1 条').waitFor()
  assert.ok(await action(nav.last(), '下一页').isDisabled())
  await action(nav.last(), '上一页').click()
  await nav.first().getByText('第 1 页 · 本页 2 条').waitFor()
  await action(list, '全部').click()
  await nav.first().waitFor({ state: 'hidden' })
  pass('单页隐藏翻页控件，多页可向后翻到末页再返回首页')
}

async function mandates() {
  await button('持续跟进').click()
  await page
    .getByRole('list', { name: '委托列表' })
    .getByRole('button', { name: /报价变化提醒.*详情$/ })
    .click()
  const dialog = page.locator('dialog[open]').last()
  await page.route('**/api/huohuo/mandate-history?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('section') !== 'notifications')
      return route.continue()
    const response = await route.fetch()
    const data = await response.json()
    const decision = data.decisions[0]
    decision.research_conclusion = { title: '合成研究结论', body: '已核对本次变化。' }
    data.notifications = [{ decision_id: decision.decision_id, channel: 'email', status: 'failed' }]
    await route.fulfill({ response, json: data })
  })
  await dialog.getByRole('button', { name: /提醒记录/ }).click()
  await dialog.getByText('合成研究结论').waitFor()
  await dialog.getByText('邮件 · 发送失败', { exact: true }).waitFor()
  assert.ok(await dialog.getByText('执行与排查信息').evaluate((el) => !el.parentElement.open))
  pass('研究结论直接显示本次投递失败，排查信息保持折叠')
  await button('修改约定').click()
  const form = dialog.locator('#huohuo-mandate-agreement')
  const combo = (n) => form.getByRole('combobox').nth(n)
  await choose(combo(0), '行情与量价指标')
  await choose(combo(2), '指标达到阈值')
  const threshold = form.getByRole('spinbutton', { name: '阈值' })
  await threshold.fill('30')
  await choose(combo(0), '日线技术指标')
  const save = button('确认保存')
  assert.ok(await save.isDisabled())
  assert.equal(await threshold.inputValue(), '')
  await choose(combo(0), '行情与量价指标')
  assert.equal(await threshold.inputValue(), '30')
  await choose(combo(0), '日线技术指标')
  await choose(combo(3), 'RSI(14)')
  assert.ok(await save.isDisabled())
  assert.equal(await threshold.inputValue(), '')
  await threshold.fill('0')
  assert.ok(await save.isEnabled())
  await choose(combo(3), 'MACD 柱')
  assert.equal(await threshold.inputValue(), '')
  assert.ok(await save.isDisabled())
  await threshold.pressSequentially('-0.35')
  assert.equal(await threshold.inputValue(), '-0.35')
  assert.ok(await save.isEnabled())
  await choose(combo(0), '相关新闻')
  assert.ok(await save.isDisabled())
  await choose(combo(2), '有证据的重要变化')
  assert.ok(await save.isEnabled())
  await button('取消修改').click()
  pass('切回原范围恢复价格，选择 RSI 后必须重填阈值，支持 0 和非数值范围')
}

try {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await enter()
  if (mode === '--strategy') await strategy()
  else {
    await composer()
    await attention()
    await notifications()
    await pagination()
    await mandates()
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
