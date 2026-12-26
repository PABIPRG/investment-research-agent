/** Isolated DSH + real sidecar commands, synthetic securities, no market requests. */
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'
import { connectionRow, switchSource, sourceTab, openCoverage } from './uat-source-controls.mjs'

export async function verifySourceOnboarding(out) {
  const wide = { width: 1360, height: 910 },
    narrow = { width: 390, height: 844 }
  const { browser, page, button, enter, errors, origin } = await controlBrowser(out, wide)
  const source = page.getByRole('region', { name: '行情与基础数据源' })
  const dialog = page.locator('dialog[open]').last()
  const btn = (name, root = dialog) => root.getByRole('button', { name, exact: true })
  const click = (name, root) => btn(name, root).click()
  const when = (text) =>
    dialog
      .getByText(text, { exact: typeof text === 'string' })
      .first()
      .waitFor()
  const stock = '恢复·股票',
    fund = '恢复·ETF'
  const row = (name) => page.locator('tbody tr').filter({ has: button(name) })
  const checks = [],
    failed = [],
    sent = []
  const pass = (name) => {
    checks.push(name)
    console.log('通过', name)
  }
  const fit = async (root) =>
    assert.ok(await root.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '内容不应横向溢出')
  const path = '**/api/huohuo/data-plane-command'
  const api = (name, body) =>
    page.evaluate(
      async ([name, body]) => {
        const r = await fetch(
          '/api/huohuo/' + name,
          body
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }
            : { cache: 'no-store' },
        )
        const data = await r.json()
        if (!r.ok) throw Error(name + ' ' + r.status + ' ' + (data.detail ?? data.error))
        return data
      },
      [name, body],
    )
  const inventory = async () =>
    (
      await api('data-plane-command', { operation: 'agreement', command: { action: 'inventory' } })
    ).targets.filter((t) => t.kind === 'strategy')
  const settings = async () => {
    await button('设置').first().click()
    await button('资料源').first().click()
    await source.waitFor()
  }
  const list = async () => {
    await button('验证与演进').first().click()
    await row(stock).waitFor()
  }
  const detail = async (name, action) => {
    await click(name, row(name))
    await click(action, dialog.getByRole('region', { name: '策略操作' }))
  }
  const close = async () => {
    await page.keyboard.press('Escape')
  }
  page.on('response', (r) => {
    const u = new URL(r.url())
    if (u.origin === origin && u.pathname.startsWith('/api/huohuo/') && r.status() >= 400)
      failed.push([u.pathname, r.status()])
  })
  page.on('request', (req) => {
    if (!req.url().endsWith('/data-plane-command')) return
    const body = req.postDataJSON()
    if (body?.operation === 'agreement') sent.push(body.command.action)
  })
  async function chat() {
    await settings()
    await sourceTab(page, '市场覆盖')
    for (const market of ['港股', '北交所']) {
      for (const kind of ['实时快照', '日线行情']) {
        await openCoverage(source, market, kind)
        assert.equal(
          await btn(market + ' · ' + kind, source).getAttribute('aria-description'),
          '仅本地',
        )
      }
      const names = await openCoverage(source, market, '证券名录')
      assert.equal(await btn('核对对话权限', names).count(), 0)
    }
    const counter = await openCoverage(source, '港股', '港币柜台历史行情')
    await counter.getByText('仅本地，可核对对话权限').waitFor()
    for (const kind of ['公司公告', '公司资料']) {
      const cn = await openCoverage(source, '沪深', kind)
      const adapter = cn.locator('li').filter({ hasText: 'AKShare 聚合公开接口' })
      await click('核对对话权限', adapter)
      await btn('确认对话权限').waitFor()
      assert.ok((await dialog.innerText()).includes('沪深 · ' + kind + ' · 巨潮资讯'))
      await click('取消')
    }
    pass('同一巨潮来源下，AKShare 的公告和公司资料均能单独预览权限')
    const hk = await openCoverage(source, '港股', '日线行情')
    await click('核对对话权限', hk)
    await when(/允许.*发送给模型/)
    assert.match(await dialog.innerText(), /港股 · 日线行情 · 腾讯：允许/)
    assert.doesNotMatch(await dialog.innerText(), / · (新浪|东方财富)：允许/)
    await click('取消')
    assert.equal(sent.includes('commit'), false)
    pass('港股和北交所基础行情均可本地查，证券名录无对话授权，取消不提交')
    await click('核对对话权限', hk)
    await btn('确认对话权限').waitFor()
    let stored
    const start = sent.length
    await page.route(path, async (route) => {
      const command = route.request().postDataJSON()?.command
      if (command?.action === 'commit') {
        const r = await route.fetch()
        assert.equal(r.status(), 200)
        const receipt = await r.json()
        assert.equal(receipt.operation, 'grant_chat')
        stored = receipt.operation_id
        return route.abort('failed')
      }
      if (command?.action === 'result') return route.abort('failed')
      return route.continue()
    })
    await click('确认对话权限')
    await when(/上次提交结果还未核实/)
    await btn('查询处理结果').waitFor()
    assert.ok(stored)
    assert.equal(await btn('确认对话权限').count(), 0)
    await page.unroute(path)
    await page.reload()
    await settings()
    await click('查询上次处理结果', source)
    await click('查询处理结果')
    await when('已确认对话使用范围')
    await when('操作编号 ' + stored)
    assert.deepEqual(sent.slice(start), ['commit', 'result', 'result'])
    await click('完成')
    await btn('委托与策略的资料源', source).waitFor()
    await sourceTab(page, '市场覆盖')
    const granted = await openCoverage(source, '港股', '日线行情')
    await granted.getByText('已允许对话处理').waitFor()
    assert.equal(await btn('核对对话权限', granted).count(), 0)
    assert.equal(await btn('北交所 · 日线行情', source).getAttribute('aria-description'), '仅本地')
    await close()
    await source.waitFor({ state: 'hidden' })
    pass('已提交时丢弃响应和首次查询，刷新后按原编号找回回执，仅港股日线允许对话')
  }
  async function nativeGrant() {
    const { send } = stockListControls(page, button)
    for (const confirm of [false, true]) {
      const label = confirm ? '确认执行' : '取消'
      await send(label + '北交所对话授权回放')
      await page
        .getByText(/北交所 · 日线行情 · 腾讯：允许/)
        .last()
        .waitFor()
      await page.getByText(label, { exact: true }).last().click()
      const submit = page.getByRole('button', { name: /^提交/ }).last()
      if (await submit.isVisible()) await submit.click()
      await page
        .getByText(confirm ? '已收到北交所对话授权回执' : '已取消北交所对话授权', { exact: false })
        .last()
        .waitFor()
      await settings()
      await sourceTab(page, '市场覆盖')
      const daily = await openCoverage(source, '北交所', '日线行情')
      await daily.getByText(confirm ? '已允许对话处理' : '仅本地，可核对对话权限').waitFor()
      assert.equal(
        await btn('北交所 · 实时快照', source).getAttribute('aria-description'),
        '仅本地',
      )
      await close()
      await source.waitFor({ state: 'hidden' })
    }
    pass('聊天取消后仍仅本地，原生确认后设置只开放北交所腾讯日线的对话用途')
  }
  const hidden = '筛选外策略'
  const filter = page.getByLabel('搜索策略或证券', { exact: true })
  async function draft(name, n) {
    await button('新增策略').click()
    await dialog.getByLabel('策略名称').fill(name)
    await dialog.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
    await dialog.getByRole('option').filter({ hasText: '贵州茅台' }).click()
    await dialog.getByRole('spinbutton').first().fill(String(n))
    await dialog.getByLabel('研究假设').fill('比较快慢均线交叉后的趋势')
    await click('预览策略')
    await btn('返回修改').waitFor()
  }
  async function recover() {
    await list()
    assert.match(await row(stock).innerText(), /600519/)
    assert.match(await row(fund).innerText(), /513180/)
    await page.getByText('后台验证 · 缺少使用权限', { exact: true }).waitFor()
    await detail(stock, '确认授权')
    await btn('确认来源和权限').waitFor()
    assert.match(await dialog.innerText(), /后台定时访问/)
    assert.doesNotMatch(await dialog.innerText(), /恢复·ETF/)
    await click('取消')
    await btn('确认授权', dialog).waitFor()
    await close()
    assert.ok((await inventory()).every((t) => t.agreement_version === 0))
    pass('详情确认授权只列当前策略，取消后两条策略均未绑定')
    await draft(hidden, 6)
    await btn('保存并确认来源和权限').waitFor()
    assert.match(await dialog.innerText(), /后台定时访问/)
    await click('仅保存策略')
    await button('核对 3 条推荐来源').waitFor()
    assert.ok(
      (await inventory()).every(
        (t) => t.agreement_version === 0 && t.issue.status === 'missing_permission',
      ),
    )
    await filter.fill('恢复')
    await button('核对 2 条推荐来源').click()
    await btn('确认来源和权限').waitFor()
    assert.equal(await dialog.getByText(hidden, { exact: true }).count(), 0)
    await when(stock)
    await when(fund)
    await click('确认来源和权限')
    await when('已保存来源约定')
    assert.equal(await dialog.locator('li').count(), 2)
    await click('完成')
    await page.reload()
    await list()
    const targets = await inventory()
    assert.equal(targets.length, 3)
    assert.equal(targets.find((t) => t.name === hidden).agreement_version, 0)
    assert.ok(
      targets
        .filter((t) => t.name !== hidden)
        .every((t) => t.agreement_version === 1 && t.status === 'ready'),
    )
    pass('新建仅保存策略无扩权，筛选后批量操作未提交筛选之外的策略')
    assert.equal(await button('核对 2 条推荐来源').count(), 0)
    assert.doesNotMatch(await row(stock).innerText(), /跟踪中|确认授权/)
    pass('股票与场内 ETF 批量确认，刷新后两条约定均有效且未误报跟踪中')
    await draft('自动匹配', 7)
    assert.match(await dialog.innerText(), /推荐资料源/)
    assert.equal(await btn('保存并确认来源和权限').count(), 0)
    await click('确认执行')
    await row('自动匹配').waitFor()
    assert.equal((await inventory()).find((t) => t.name === '自动匹配').status, 'ready')
    pass('授权已足够时新建策略，保存确认直接写下约定')
    await filter.fill('恢复')
    await page.locator('summary').filter({ hasText: '系统运行与记录' }).click()
    await button('后台设置').click()
    await dialog.getByLabel('回测间隔（天）').fill('8')
    await click('预览后台约定')
    await click('确认执行')
    await button('核对 2 条推荐来源').waitFor()
    assert.ok(
      (await inventory())
        .filter((t) => t.name.startsWith('恢复'))
        .every((t) => t.agreement_version === 1 && t.status === 'waiting_for_binding'),
    )
    await button('核对 2 条推荐来源').click()
    await btn('确认保存约定').waitFor()
    assert.equal(await dialog.getByText('查看原约定', { exact: true }).count(), 2)
    await click('取消')
    await page.setViewportSize(narrow)
    await detail(stock, '使用推荐来源')
    await when('查看原约定')
    await when(/重新安排.*回测/)
    await fit(dialog)
    await click('确认保存约定')
    await when('已保存来源约定')
    await fit(dialog)
    await click('完成')
    await close()
    await page.setViewportSize(wide)
    await click('使用推荐来源', row(fund))
    await click('确认保存约定')
    await when('已保存来源约定')
    await click('完成')
    assert.ok(
      (await inventory())
        .filter((t) => t.name.startsWith('恢复'))
        .every((t) => t.agreement_version === 2 && t.status === 'ready'),
    )
    pass('调整回测间隔使第一版失效，批量预览和窄屏详情、列表单条恢复到第二版')
  }
  async function schedule() {
    await filter.fill('')
    await button('后台设置').click()
    await dialog.getByRole('checkbox', { name: new RegExp(hidden) }).uncheck()
    await dialog.getByRole('checkbox', { name: '启用后台验证' }).uncheck()
    await click('预览后台约定')
    await click('确认执行')
    await btn('开启验证', row(stock)).waitFor()
    await draft('关闭后新建', 8)
    assert.match(await dialog.innerText(), /后台验证已关闭/)
    assert.doesNotMatch(await dialog.innerText(), /同时确认推荐|保存并确认来源和权限/)
    await click('暂不执行')
    await detail(stock, '开启验证')
    assert.ok(await dialog.getByRole('checkbox', { name: '启用后台验证' }).isChecked())
    await click('预览后台约定')
    await click('确认执行')
    await dialog.getByRole('region', { name: '策略操作' }).waitFor()
    await close()
    await btn('加入后台', row(hidden)).waitFor()
    await detail(hidden, '加入后台')
    for (const name of [stock, fund, hidden])
      assert.ok(await dialog.getByRole('checkbox', { name: new RegExp(name) }).isChecked())
    await click('预览后台约定')
    await click('确认执行')
    await btn('使用推荐来源', dialog).waitFor()
    await close()
    assert.ok((await inventory()).some((t) => t.name === hidden))
    pass('后台关闭时创建预览不承诺绑定，详情开启验证、重新加入后台并保留其他成员')
  }
  async function unavailable() {
    const connection = (command) =>
      api('data-plane-command', {
        operation: 'connection',
        command: { ...command, request_id: randomUUID() },
      })
    const rights = Object.fromEntries(
      ['query', 'local', 'compute', 'backtest', 'evidence', 'derived', 'retain', 'scheduled'].map(
        (k) => [k, 'allow'],
      ),
    )
    for (const adapter_id of ['sina_tencent', 'baostock'])
      await connection({
        action: 'add',
        adapter_id,
        name: '替代' + adapter_id,
        enabled: true,
        scope: { rights },
      })
    const accounts = async () => (await api('data-plane')).connections
    const active = (await accounts()).filter(
      (c) => c.enabled && ['sina_tencent', 'baostock', 'akshare'].includes(c.connection_id),
    )
    const disable = async (rows) => {
      for (const c of rows)
        await connection({
          action: 'update',
          connection_id: c.connection_id,
          enabled: false,
          expected_revision: c.revision,
        })
      await button('刷新记录').click()
    }
    await disable(active)
    await btn('切换来源', row(stock)).waitFor()
    await page.getByText('后台验证 · 资料源不可用', { exact: true }).waitFor()
    await detail(stock, '切换来源')
    await btn('核对约定').waitFor()
    await when(stock)
    assert.ok((await dialog.getByRole('combobox', { name: '主用' }).count()) >= 2)
    await click('取消')
    await close()
    await disable((await accounts()).filter((c) => c.display_name.startsWith('替代')))
    await btn('配置来源', row(stock)).waitFor()
    await detail(stock, '配置来源')
    await source.getByRole('list', { name: '数据服务' }).waitFor()
    for (const c of active) await switchSource(connectionRow(source, c.display_name), true)
    await close()
    await source.waitFor({ state: 'hidden' })
    await close()
    await row(stock).waitFor()
    await page.reload()
    await list()
    assert.equal((await inventory()).find((t) => t.name === stock).status, 'ready')
    assert.equal(await btn('配置来源', row(stock)).count(), 0)
    pass('来源失效可从详情切换，全部不可用时直达设置，恢复连接后旧约定仍有效')
  }
  try {
    await enter()
    page.setDefaultTimeout(6500)
    await chat()
    await nativeGrant()
    await recover()
    await schedule()
    await unavailable()
    assert.deepEqual(errors, [])
    assert.deepEqual(failed, [])
    await writeFile(
      join(out, 'source-onboarding.json'),
      JSON.stringify({ status: 'passed', checks }, null, 2),
    )
  } catch (error) {
    console.error('已完成', checks.length, '请求失败', failed, '浏览器异常', errors)
    console.error(
      '当前受控页面',
      await page
        .locator('dialog[open],main')
        .last()
        .innerText({ timeout: 1000 })
        .then((t) => t.slice(-500))
        .catch(() => ''),
    )
    throw error
  } finally {
    await browser.close()
  }
}
