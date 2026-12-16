// Run against `node scripts/smoke-skills.mjs --serve --strategy`.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { controlBrowser, setPageScale, theme } from './uat-dsh-browser.mjs'

const root = resolve('.')
const out = process.env.HUOHUO_SMOKE_OUT
  ? resolve(process.env.HUOHUO_SMOKE_OUT)
  : join(root, 'artifacts/skills-smoke')
const { browser, page, errors, enter } = await controlBrowser(out, { width: 1440, height: 1000 })
const report = { status: 'not-tested', checks: [], screenshots: [], data: 'synthetic' }
const pass = (name) => report.checks.push({ name, status: 'passed' })

async function returnColor(locator, direction) {
  const reading = await locator.evaluate((el) => {
    const color = getComputedStyle(el).color
    const context = document.createElement('canvas').getContext('2d')
    context.fillStyle = color
    context.fillRect(0, 0, 1, 1)
    return { color, rgb: [...context.getImageData(0, 0, 1, 1).data] }
  })
  const [red, green, blue] = reading.rgb
  if (direction === 'rise') assert.ok(red > green && red > blue, '正收益应为红色')
  else if (direction === 'fall') assert.ok(green > red && green > blue, '负收益应为绿色')
  else await theme(locator, { color: 'label-primary' })
  return reading.color
}

try {
  await enter()
  const strategyNavigation = page.getByRole('button', { name: '验证与演进', exact: true })
  await strategyNavigation.click()
  await page.getByRole('heading', { name: '验证与演进' }).waitFor()
  await page.getByRole('heading', { name: '我的策略' }).waitFor()
  assert.equal(await page.locator('section[aria-label="我的策略"] thead').count(), 1)
  for (const state of ['全部', '待回测', '跟踪中', '观察中', '已停止']) {
    assert.ok(await page.getByRole('button', { name: new RegExp(`^${state}（`) }).isVisible())
  }
  assert.equal(
    await page
      .locator('section[aria-label="我的策略"] [data-strategy-route] [data-route-node]')
      .count(),
    4,
  )
  assert.equal(
    await page.locator('section[aria-label="我的策略"] [data-pending-shortcut]').count(),
    1,
  )
  pass('统一策略表、融合阶段轨筛选与待确认提醒入口')
  const chosenFilter = page.locator('[data-route-region] button[aria-pressed="true"]')
  const filterTheme = { color: 'label-primary', backgroundColor: 'interactive-bg-hover' }
  await theme(chosenFilter, filterTheme)
  const menus = page.locator('details[data-strategy-more][open]')
  await page.getByLabel('白酒动量候选的更多操作').click()
  assert.equal(await menus.count(), 1)
  await page.getByLabel('白酒动量衍生的更多操作').click()
  assert.equal(await menus.count(), 1)
  await page.getByLabel('搜索策略或证券').click()
  assert.equal(await menus.count(), 0)
  await page.getByLabel('白酒动量候选的更多操作').click()
  await page.keyboard.press('Escape')
  assert.equal(await menus.count(), 0)
  assert.equal(
    await page.getByLabel('白酒动量候选的更多操作').evaluate((el) => el === document.activeElement),
    true,
  )
  pass('更多菜单互斥、点击外部和 Esc 关闭并恢复焦点')
  await page.getByRole('button', { name: /^观察中（/ }).click()
  await page.getByRole('button', { name: '银行动量观察', exact: true }).click()
  const dialog = page.locator('dialog[open]').last()
  await dialog.getByRole('heading', { name: '观察中，继续跟踪' }).waitFor()
  assert.equal(await dialog.locator(':scope > footer:visible').count(), 0, '桌面详情保留原有高度')
  const evolution = dialog.locator('[data-route-disclosure]')
  assert.equal(await evolution.locator('summary:visible').count(), 1, '概览应直接展示进化状态')
  assert.match(await evolution.locator('summary').innerText(), /跟踪中 → 观察中 · 已生效/)
  assert.equal(await dialog.locator('[data-route-node="watch"][aria-current="true"]').count(), 1)
  assert.equal(await dialog.locator('[data-route-node][aria-current]').count(), 1)
  assert.equal(await dialog.locator('[data-strategy-route] button').count(), 0)
  assert.equal(
    await dialog.locator('[data-route-edge="demote"][data-route-evidence="applied"]').count(),
    1,
  )
  await dialog
    .getByText(/暂停推荐/)
    .first()
    .waitFor()
  assert.equal(await dialog.locator('progress').count(), 0)
  const backtestLink = dialog.getByRole('button', { name: '查看回测', exact: true })
  assert.deepEqual(
    await backtestLink.evaluate((el) => {
      const style = getComputedStyle(el)
      return { borderTopWidth: style.borderTopWidth, backgroundColor: style.backgroundColor }
    }),
    { borderTopWidth: '0px', backgroundColor: 'rgba(0, 0, 0, 0)' },
  )
  await theme(backtestLink, { color: 'link' })
  await theme(dialog.locator('[data-route-evidence="applied"]'), {
    stroke: 'state-business-primary',
  })
  await backtestLink.click()
  const backtestReport = dialog.locator('[data-backtest-report]')
  // 详情在下一帧展开并聚焦报告，点击完成时可能尚未执行。
  await backtestReport.locator('summary:focus').waitFor()
  assert.equal(await backtestReport.evaluate((el) => el.open), true)
  assert.equal(
    await backtestReport.locator('summary').evaluate((el) => el === document.activeElement),
    true,
  )
  await dialog
    .getByText('已保存回测结论：样本外未达标。当前记录缺少详细报告。', { exact: true })
    .waitFor()
  await dialog.getByRole('region', { name: '策略规则说明' }).waitFor()
  pass('回测复核直接展开并聚焦，保留老策略已有结论')
  await dialog.getByRole('button', { name: '交易记录', exact: true }).click()
  await dialog.getByRole('region', { name: '模拟交易记录' }).waitFor()
  await dialog.getByText('尚无模拟成交', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: '进化历史', exact: true }).click()
  await dialog.getByRole('heading', { name: '近期进化记录' }).waitFor()
  await page.keyboard.press('Escape')
  pass('观察仍跟踪，详情分区可访问，不画虚假线性终点')
  await page.getByRole('button', { name: /^已停止（/ }).click()
  await page.getByRole('button', { name: '白酒动量手动停止', exact: true }).click()
  assert.equal(await dialog.locator('[data-route-node="stopped"][aria-current="true"]').count(), 1)
  assert.equal(await dialog.locator('[data-fact="manual-stop"]').count(), 1)
  assert.equal(await dialog.locator('[data-route-evidence="applied"]').count(), 0)
  await theme(dialog.locator('[data-route-node="stopped"][aria-current]'), {
    color: 'label-primary',
    backgroundColor: 'interactive-bg-hover',
  })
  await dialog.getByRole('heading', { name: '已手动停止' }).waitFor()
  await dialog.getByText('当前 · 手动停止', { exact: true }).waitFor()
  await dialog.getByText('已手动停止模拟跟踪', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  pass('路线筛选已停止，手动停止不冒充评估淘汰')
  await page.getByRole('button', { name: /^全部（/ }).click()
  await page.getByRole('button', { name: '白酒动量候选', exact: true }).click()
  await dialog.getByRole('heading', { name: '白酒动量候选', exact: true }).waitFor()
  await dialog.getByText('动量 · 观察 10 天', { exact: false }).waitFor()
  await dialog.getByRole('button', { name: '运行回测', exact: true }).first().waitFor()
  await dialog.getByRole('button', { name: '策略规则', exact: true }).click()
  await dialog.locator('[data-backtest-report] > summary').click()
  await dialog.getByText('更多操作', { exact: true }).click()
  const runBacktest = dialog.getByRole('button', { name: '运行回测', exact: true })
  await runBacktest.click()
  await page
    .locator('dialog[open]')
    .last()
    .getByRole('button', { name: '预览回测范围', exact: true })
    .click()
  await page
    .locator('dialog[open]')
    .last()
    .getByRole('button', { name: '暂不执行', exact: true })
    .click()
  assert.equal(
    await dialog
      .getByRole('button', { name: '策略规则', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  )
  assert.equal(await dialog.locator('[data-backtest-report][open]').count(), 1)
  assert.equal(await runBacktest.evaluate((el) => el === document.activeElement), true)
  await page.keyboard.press('Escape')
  assert.equal(await runBacktest.isVisible(), false)
  assert.equal(await dialog.isVisible(), true)
  assert.equal(
    await dialog
      .getByRole('button', { name: '更多操作', exact: true })
      .evaluate((el) => el === document.activeElement),
    true,
  )
  await page.keyboard.press('Escape')
  pass('取消回测后保留分区、展开的报告和更多操作，焦点回到原按钮')
  await page.getByRole('button', { name: '白酒动量升级', exact: true }).click()
  await dialog.getByRole('button', { name: '白酒动量衍生', exact: true }).click()
  await dialog.getByRole('heading', { name: '白酒动量衍生', exact: true }).waitFor()
  assert.equal(
    await dialog.getByRole('button', { name: '概览', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  await page.keyboard.press('Escape')
  assert.equal(await dialog.getAttribute('aria-label'), '白酒动量升级')
  assert.equal(
    await dialog
      .getByRole('button', { name: '白酒动量衍生' })
      .evaluate((el) => el === document.activeElement),
    true,
  )
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  pass('关闭衍生策略先回到原策略，再关闭才回列表')
  const pendingEntry = page.locator('[data-pending-shortcut]')
  assert.equal(await pendingEntry.count(), 1, '固定样例应有一个可用的待确认入口')
  {
    const strategyId = 'STR_cccccccccccccccccccccccc'
    await page.evaluate((id) => {
      location.hash = `huohuo-view=evolution&strategy=${id}&signal=SIG_${'a'.repeat(32)}`
    }, strategyId)
    await dialog.getByRole('button', { name: '交易记录', exact: true }).waitFor()
    assert.equal(
      await dialog
        .getByRole('button', { name: '交易记录', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    await page.keyboard.press('Escape')
    await pendingEntry.click()
    await dialog.getByText('观察中 → 跟踪中', { exact: false }).waitFor()
    assert.equal(
      await dialog
        .locator('[data-detail-content] section')
        .first()
        .evaluate((el) => getComputedStyle(el).borderTopWidth),
      '0px',
    )
    assert.equal(
      await dialog
        .getByRole('button', { name: '进化历史', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '白酒动量评估', exact: true }).click()
    await dialog.getByText('建议升级至跟踪中，待你确认', { exact: true }).waitFor()
    assert.ok(await evolution.evaluate((el) => el.open))
    assert.ok(
      await evolution.evaluate(
        (el) =>
          el.getBoundingClientRect().bottom <=
          el.closest('[data-detail-content]').querySelector('dl').getBoundingClientRect().top,
      ),
      '进化状态应在模拟收益和收益曲线之前',
    )
    await evolution.locator('summary').click()
    assert.equal(await evolution.locator('[data-strategy-route]').isVisible(), false)
    assert.match(await evolution.locator('summary').innerText(), /当前观察中/)
    assert.ok(await dialog.getByText('建议升级至跟踪中，待你确认').isVisible())
    await evolution.locator('summary').click()
    pass('进化状态默认展开，收起仍保留当前阶段与待确认建议')
    assert.equal(await dialog.locator('[data-route-node="watch"][aria-current="true"]').count(), 1)
    assert.equal(
      await dialog.locator('[data-route-node="tracking"][data-pending="true"]').count(),
      1,
    )
    assert.equal(
      await dialog.locator('[data-route-edge="restore"][data-route-evidence="pending"]').count(),
      1,
    )
    assert.equal(
      await dialog.getByRole('button', { name: '概览', exact: true }).getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(await dialog.locator('[data-route-legend]').isVisible(), true)
    assert.ok(
      await dialog
        .locator('[data-route-legend]')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().bottom <=
            el.closest('[data-detail-body]').getBoundingClientRect().bottom,
        ),
      '高屏概览应完整显示状态路线和图例',
    )
    const trendSvg = dialog.locator('figure svg')
    assert.equal(await trendSvg.getAttribute('preserveAspectRatio'), null)
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForFunction(
        (dark) => document.body.hasAttribute('data-ds-dark-theme') === dark,
        colorScheme === 'dark',
      )
      await page.mouse.move(0, 0)
      await theme(chosenFilter, filterTheme)
      await theme(dialog.getByRole('button', { name: '概览', exact: true }), {
        color: 'state-business-primary',
      })
      const primaryTheme = {
        backgroundColor: 'button-primary-fill',
        color: 'label-primary-foreground',
      }
      await theme(page.locator('[data-strategy-page-actions] > button').first(), primaryTheme)
      await theme(dialog.getByRole('button', { name: '查看调整', exact: true }), primaryTheme)
      await theme(dialog.locator('[data-route-node][aria-current]'), {
        borderTopColor: 'state-business-primary',
        backgroundColor: 'state-business-tertiary',
      })
      await theme(dialog.locator('[data-route-node][data-pending]'), {
        backgroundColor: 'state-warn-tertiary',
      })
      await theme(trendSvg.locator('path[fill="none"]'), { stroke: 'state-business-primary' })
      const returns = page.locator('section[aria-label="我的策略"] td[data-label="模拟收益"]')
      const rise = await returnColor(returns.getByText('+5.00%', { exact: true }), 'rise')
      await returnColor(returns.getByText('-6.00%', { exact: true }), 'fall')
      await theme(returns.filter({ hasText: '—' }).first(), { color: 'label-secondary' })
      assert.equal(await returnColor(dialog.locator('dl dd span').first(), 'rise'), rise)
      assert.equal(await returnColor(trendSvg.locator('circle'), 'rise'), rise)
      await returnColor(dialog.locator('dl dd').nth(1), 'neutral')
      pass(
        colorScheme +
          ' 下 DSH 筛选、页签、操作与路线保留主题，列表、指标和曲线读数涨红跌绿，回撤中性',
      )
    }
    await page.emulateMedia({ colorScheme: 'light' })
    const trendBox = await trendSvg.boundingBox()
    const viewBox = await trendSvg.getAttribute('viewBox')
    const [, , vbW, vbH] = (viewBox ?? '').split(/\s+/).map(Number)
    assert.ok(
      trendBox &&
        vbW > 0 &&
        vbH > 0 &&
        Math.abs(trendBox.width / trendBox.height - vbW / vbH) <= 0.08,
      `走势图 SVG 比例失真: box=${JSON.stringify(trendBox)}, viewBox=${viewBox}`,
    )
    await dialog.getByRole('button', { name: '查看调整', exact: true }).click()
    await dialog.getByText('观察中 → 跟踪中', { exact: false }).waitFor()
    await dialog.getByRole('button', { name: '查看并确认应用', exact: true }).waitFor()
    pass('查看调整直达对应的进化预案，未执行应用')
    await page.keyboard.press('Escape')
    await page.evaluate((id) => {
      location.hash = `huohuo-view=evolution&strategy=${id}&preview=${'b'.repeat(32)}`
    }, strategyId)
    await dialog.getByRole('button', { name: '进化历史', exact: true }).waitFor()
    assert.equal(
      await dialog
        .getByRole('button', { name: '进化历史', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    const changedReminder = dialog.getByText(
      '提醒对应的调整已发生变化，请查看当前预案和进化记录。',
      {
        exact: true,
      },
    )
    await changedReminder.waitFor()
    await dialog.getByRole('button', { name: '更多操作', exact: true }).click()
    await dialog.getByRole('button', { name: '运行回测', exact: true }).click()
    await dialog.getByRole('button', { name: '预览回测范围' }).waitFor()
    await page.keyboard.press('Escape')
    assert.ok(await changedReminder.isVisible(), '关闭二级弹窗后仍应能看到本次提醒的上下文')
    await page.keyboard.press('Escape')
    assert.equal(await dialog.isVisible(), true)
    await page.keyboard.press('Escape')
    await page.reload()
    await page.getByRole('button', { name: '验证与演进', exact: true }).click()
    await page.getByRole('heading', { name: '我的策略' }).waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    pass('信号和进化提醒按策略定位，手动关闭消费定位，刷新不重开')
    for (const [status, reason] of [
      ['stale', '评估依据已变化'],
      ['expired', '预案已过期'],
    ]) {
      const staleSnapshot = async (route) => {
        const data = await (await route.fetch()).json()
        Object.assign(data.previews[strategyId], { valid: false, preview_status: status })
        const strategy = data.strategies.find((s) => s.id === strategyId)
        strategy.execution_policy = {
          ...strategy.execution_policy,
          evolution_notifications: true,
          auto_apply_evolution: status === 'stale',
        }
        await route.fulfill({ json: data })
      }
      await page.route('**/api/huohuo/strategies', staleSnapshot)
      await page.getByRole('button', { name: '刷新记录', exact: true }).click()
      await pendingEntry.waitFor({ state: 'hidden' })
      const row = page.locator('tr').filter({ hasText: '白酒动量评估' })
      await row.getByText(reason, { exact: true }).waitFor()
      const prepare = async (root, retry = false) => {
        const trigger = root.getByRole('button', { name: '重新评估', exact: true })
        if (retry) {
          await page.route(
            '**/api/huohuo/strategy-command',
            (route) => route.fulfill({ status: 503, json: { detail: '预览暂时不可用' } }),
            { times: 1 },
          )
          await trigger.click()
          await dialog.getByRole('alert').filter({ hasText: '预览暂时不可用' }).waitFor()
          assert.equal(await dialog.getByRole('button', { name: '确认执行' }).count(), 0)
        }
        const request = page.waitForRequest('**/api/huohuo/strategy-command')
        if (retry) await dialog.getByRole('button', { name: '重新预览' }).click()
        else await trigger.click()
        const body = (await request).postDataJSON()
        assert.equal(body.operation, 'prepare')
        assert.equal(body.action, 'evolve')
        assert.deepEqual(body.payload, { strategy_id: strategyId, revision: 1 })
        const cancel = dialog.getByRole('button', { name: '暂不执行' })
        await cancel.waitFor()
        assert.equal(await dialog.getByText(/已开启自动应用/).count(), status === 'stale' ? 1 : 0)
        await cancel.click()
        assert.ok(await trigger.evaluate((el) => document.activeElement === el))
      }
      await prepare(row, status === 'expired')
      await page.getByRole('button', { name: '白酒动量评估', exact: true }).click()
      await dialog.getByText(reason, { exact: true }).waitFor()
      assert.ok(await evolution.locator('[data-route-node="watch"][aria-current]').isVisible())
      assert.equal(
        await evolution.locator('[data-pending],[data-route-evidence="pending"]').count(),
        0,
      )
      assert.equal(await dialog.getByRole('button', { name: '查看调整' }).count(), 0)
      await evolution.locator('summary').click()
      await prepare(dialog)
      assert.equal(await evolution.evaluate((el) => el.open), false)
      await dialog.getByRole('button', { name: '进化历史', exact: true }).click()
      await dialog.getByText(reason, { exact: true }).waitFor()
      assert.equal(await dialog.getByRole('button', { name: '查看并确认应用' }).count(), 0)
      await prepare(dialog)
      assert.equal(
        await dialog
          .getByRole('button', { name: '进化历史', exact: true })
          .getAttribute('aria-pressed'),
        'true',
      )
      await page.keyboard.press('Escape')
      await page.unroute('**/api/huohuo/strategies', staleSnapshot)
      await page.getByRole('button', { name: '刷新记录', exact: true }).click()
      await pendingEntry.waitFor()
    }
    pass('预案过期或依据变化后，列表、概览与进化历史均可重新评估，取消后返回原位置，不应用旧预案')
    pass('准备评估失败后可重试，只有开启自动应用的策略才在执行前提示影响')
    let poolVersion
    await page.route(
      '**/api/huohuo/strategies',
      async (route) => {
        const data = await (await route.fetch()).json()
        poolVersion = data.state_version
        data.preview = {
          valid: false,
          preview_status: 'expired',
          actions: [{ sid: strategyId, reason: '旧全池预案' }],
        }
        await route.fulfill({ json: data })
      },
      { times: 1 },
    )
    await page.getByRole('button', { name: '刷新记录', exact: true }).click()
    const pool = page.getByRole('button', { name: '重新生成全池预案' })
    await pool.waitFor()
    const request = page.waitForRequest('**/api/huohuo/strategy-command')
    await pool.click()
    const command = (await request).postDataJSON()
    assert.equal(command.action, 'evolve')
    assert.equal(command.operation, 'prepare')
    assert.deepEqual(command.payload, { scope: 'pool', state_version: poolVersion })
    await dialog.getByRole('button', { name: '暂不执行' }).click()
    await pool.waitFor({ state: 'hidden' })
    pass('过期全池预案只使用当前策略池版本重新预览，与单条策略分开')
  }
  const search = page.getByLabel('搜索策略或证券')
  await search.fill('不存在的策略')
  await page.getByText('没有符合条件的策略', { exact: true }).waitFor()
  await page.getByRole('button', { name: '清除筛选', exact: true }).click()
  pass('搜索空结果可恢复')
  await page.getByLabel('白酒动量候选的更多操作').click()
  await page.getByRole('button', { name: '删除策略', exact: true }).first().click()
  await page.getByText('将从当前策略列表移除', { exact: false }).waitFor()
  await page.getByRole('button', { name: '暂不执行', exact: true }).click()
  assert.equal(await menus.count(), 0)
  pass('更多菜单选中后关闭，删除沿用原确认')
  await page.reload()
  await page.getByRole('button', { name: '验证与演进', exact: true }).click()
  await page.getByRole('heading', { name: '我的策略' }).waitFor()
  pass('刷新后策略仍可读取')
  await search.fill('银行')
  await page.getByRole('button', { name: /^观察中（/ }).click()
  await page.route(
    '**/api/huohuo/strategies',
    (route) => route.fulfill({ status: 503, json: { detail: '受控读取失败' } }),
    { times: 1 },
  )
  await page.getByRole('button', { name: '刷新记录', exact: true }).click()
  const failure = page.getByRole('alert').filter({ hasText: '上次的内容' })
  await failure.waitFor()
  const watch = page.getByRole('button', { name: '银行动量观察', exact: true })
  assert.ok(await watch.isVisible())
  await page.getByRole('button', { name: '再试一次', exact: true }).click()
  await failure.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), '银行')
  assert.match(await chosenFilter.innerText(), /^观察中/)
  assert.ok(await watch.isVisible())
  await search.fill('')
  await page.locator('[data-route-region] [data-reset-filter]').click()
  pass('读取失败保留已有列表，重试后仍保留搜索和阶段筛选')

  await page.screenshot({ path: join(out, 'strategy-layout-1440.png'), fullPage: true })
  report.screenshots.push('strategy-layout-1440.png')
  for (const width of [1024, 800, 768, 740, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.locator('section[aria-label="我的策略"]').evaluate((el) => {
      el.closest('main').scrollTop = 0
    })
    await page.screenshot({ path: join(out, `strategy-layout-${width}.png`), fullPage: true })
    report.screenshots.push(`strategy-layout-${width}.png`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    pass(`${width}px 无页面横向溢出`)
    await page.getByRole('button', { name: '银行动量跟踪', exact: true }).click()
    if (width <= 600) {
      const dialogBox = await dialog.boundingBox()
      assert.ok(
        dialogBox &&
          Math.abs(dialogBox.width - width) <= 1 &&
          Math.abs(dialogBox.height - 900) <= 1,
      )
    }
    assert.equal(await evolution.evaluate((el) => el.open), true)
    assert.match(await evolution.locator('summary').innerText(), /进化状态/)
    assert.ok(await evolution.locator('[data-strategy-route]').isVisible())
    const body = dialog.locator('[data-detail-body]')
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const route = dialog.locator('[data-strategy-route]')
    assert.equal(
      await route.locator('[data-route-node="tracking"][aria-current="true"]').count(),
      1,
    )
    // 等路线图完成首次测量和窄屏重排，避免对竖排节点套用横排间距检查。
    await route.locator('svg text').filter({ hasText: '完成回测' }).waitFor()
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    const routeBoxes = await route.locator('[data-route-node]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect()
        return {
          x: r.x,
          y: r.y,
          width: r.width,
          height: r.height,
          font: Number.parseFloat(getComputedStyle(node).fontSize),
        }
      }),
    )
    assert.equal(routeBoxes.length, 4)
    if (!(await route.getAttribute('data-mobile'))) {
      const caption = await route.locator('svg text').filter({ hasText: '完成回测' }).boundingBox()
      assert.ok(
        caption &&
          caption.x >= routeBoxes[0].x + routeBoxes[0].width + 3 &&
          caption.x + caption.width <= routeBoxes[1].x - 3,
      )
    }
    assert.ok(routeBoxes.every((r) => r.x >= 0 && r.x + r.width <= width && r.font >= 14))
    for (let i = 0; i < routeBoxes.length; i++)
      for (let j = i + 1; j < routeBoxes.length; j++) {
        const a = routeBoxes[i],
          b = routeBoxes[j]
        assert.ok(
          a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y,
        )
      }
    const metrics = dialog.locator('dl > div').filter({ has: page.locator('dd') })
    const metricRects = await metrics.evaluateAll((nodes) =>
      nodes.map((node) => {
        const box = node.getBoundingClientRect()
        return { top: box.top, right: box.right }
      }),
    )
    assert.equal(metricRects.length, 3)
    assert.ok(
      Math.max(...metricRects.map((r) => r.top)) - Math.min(...metricRects.map((r) => r.top)) <= 1,
    )
    assert.ok(metricRects.every((r) => r.right <= width))
    for (const name of ['概览', '交易记录', '进化历史', '策略规则']) {
      const tab = dialog.getByRole('button', { name, exact: true })
      const rect = await tab.boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width)
      assert.ok(
        await tab.evaluate(
          (el) =>
            parseFloat(getComputedStyle(el).fontSize) >= 14 && el.scrollWidth <= el.clientWidth + 1,
        ),
        `${width}px ${name} 应保留常规页签字号且文字完整`,
      )
    }
    await page.keyboard.press('Escape')
    if (width === 320) {
      await page.getByRole('button', { name: '白酒动量升级', exact: true }).click()
      const gain = dialog.locator('dd').filter({ hasText: '+12.00%' })
      assert.ok(
        await gain.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        '最窄屏的两位数收益百分比应显示完整',
      )
      await page.keyboard.press('Escape')
    }
    pass(`${width}px 详情与全部分区标签不溢出`)
  }
  const inventory = page.locator('section[aria-label="我的策略"]')
  const toolbar = inventory.locator('[data-inventory-toolbar]')
  const region = inventory.locator('[data-route-region]')
  const reset = region.locator('[data-reset-filter]')
  for (const viewport of [
    { width: 720, height: 694 },
    { width: 690, height: 694 },
    { width: 390, height: 850 },
    { width: 320, height: 850 },
  ]) {
    await page.setViewportSize(viewport)
    await page.getByLabel('搜索策略或证券').fill('银行')
    await inventory.getByRole('button', { name: /^跟踪中（/ }).click()
    await inventory.evaluate((el) => {
      el.closest('main').scrollTop = 0
    })
    assert.ok(await toolbar.isVisible())
    assert.equal(
      await inventory.getByRole('button', { name: /^跟踪中（/ }).getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(await page.getByLabel('搜索策略或证券').inputValue(), '银行')
    const route = region.locator('[data-strategy-route]')
    const railBoxes = await route.locator('[data-route-node]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }),
    )
    assert.equal(railBoxes.length, 4)
    if (viewport.width >= 690) {
      assert.ok(railBoxes.every((r) => r.x >= 0 && r.x + r.width <= viewport.width))
    } else {
      assert.ok(
        Math.max(...railBoxes.map((r) => r.y)) - Math.min(...railBoxes.map((r) => r.y)) <= 1,
      )
    }
    for (let i = 0; i < railBoxes.length; i++)
      for (let j = i + 1; j < railBoxes.length; j++) {
        const a = railBoxes[i],
          b = railBoxes[j]
        assert.ok(
          a.x + a.width <= b.x ||
            b.x + b.width <= a.x ||
            a.y + a.height <= b.y ||
            b.y + b.height <= a.y,
        )
      }
    if (viewport.width <= 390) {
      const visibleArrows = await route
        .locator('svg')
        .evaluateAll((nodes) => nodes.filter((n) => n.getBoundingClientRect().width > 0).length)
      assert.equal(visibleArrows, 0)
      const lastFilter = route.getByRole('button', { name: /^已停止（/ })
      await lastFilter.click()
      assert.equal(await lastFilter.getAttribute('aria-pressed'), 'true')
      assert.ok(
        await lastFilter.evaluate((el) => {
          const track = el.parentElement
          const filter = el.getBoundingClientRect()
          const bounds = track.getBoundingClientRect()
          return (
            track.scrollLeft > 0 &&
            filter.left >= bounds.left - 1 &&
            filter.right <= bounds.right + 1
          )
        }),
        '横向滚动后最后一个状态及数量应完整可见',
      )
      assert.equal(await page.getByLabel('搜索策略或证券').inputValue(), '银行')
      await route.getByRole('button', { name: /^跟踪中（/ }).click()
    }
    const expandedArea = await region.boundingBox(),
      expandedTable = await inventory.locator('table').boundingBox()
    assert.ok(
      expandedArea &&
        expandedTable &&
        Math.abs(expandedTable.y - expandedArea.y - expandedArea.height - 16) <= 1,
    )
    await page.getByLabel('搜索策略或证券').fill('')
    await reset.click()
    assert.ok(await inventory.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const returnCellLines = await inventory
      .locator('tbody tr')
      .first()
      .locator('td')
      .nth(2)
      .evaluate((el) => getComputedStyle(el).whiteSpace)
    assert.equal(returnCellLines, 'nowrap')
    if (viewport.width <= 390) {
      const createBtn = page.locator('[data-strategy-page-actions] > button:visible').first()
      const headerMore = page.getByLabel('更多页面操作')
      const [cb, hb] = await Promise.all([createBtn.boundingBox(), headerMore.boundingBox()])
      assert.ok(
        cb &&
          hb &&
          Math.abs(cb.y - hb.y) <= 1 &&
          cb.height >= 40 &&
          hb.height >= 40 &&
          hb.width >= 40,
      )
      await headerMore.click()
      const headerPanel = page.locator('[data-strategy-page-actions] [data-menu-panel]')
      const hBox = await headerPanel.boundingBox()
      assert.ok(hBox && hBox.x >= 0 && hBox.x + hBox.width <= viewport.width)
      await page.keyboard.press('Escape')
      assert.equal(await headerPanel.isVisible(), false)
    }
    const more = page.getByLabel('银行动量跟踪的更多操作')
    await more.scrollIntoViewIfNeeded()
    await more.click()
    const menuPanel = inventory.locator('details[data-strategy-more][open] [data-menu-panel]')
    const menuBox = await menuPanel.boundingBox()
    const main = await inventory.evaluate((el) => {
      const r = el.closest('main').getBoundingClientRect()
      return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }
    })
    assert.ok(
      menuBox &&
        menuBox.x >= Math.max(0, main.x) &&
        menuBox.x + menuBox.width <= Math.min(viewport.width, main.right) &&
        menuBox.y >= main.y &&
        menuBox.y + menuBox.height <= Math.min(viewport.height, main.bottom),
    )
    assert.equal(
      await menuPanel
        .getByRole('button')
        .first()
        .evaluate((el) => getComputedStyle(el).marginLeft),
      '0px',
    )
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '银行动量跟踪', exact: true }).click()
    for (const tab of ['概览', '交易记录', '进化历史', '策略规则']) {
      await dialog.getByRole('button', { name: tab, exact: true }).click()
      const detailMore = dialog.getByRole('button', { name: '更多操作', exact: true })
      const anchor = await detailMore.boundingBox()
      const actionId = await detailMore.getAttribute('aria-controls')
      const detailActions = dialog.locator(`[id="${actionId}"]`)
      assert.equal(await detailActions.isVisible(), false)
      await detailMore.click()
      const opened = await detailMore.boundingBox(),
        actionBox = await detailActions.boundingBox()
      assert.ok(
        anchor &&
          opened &&
          Math.abs(anchor.x - opened.x) <= 1 &&
          Math.abs(anchor.y - opened.y) <= 1,
      )
      assert.ok(actionBox && actionBox.y >= opened.y + opened.height)
      assert.ok(
        await detailActions.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
        `${viewport.width}px 更多操作浮层不应裁剪内容`,
      )
      assert.ok(
        await dialog
          .locator('[data-detail-body]')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      await page.keyboard.press('Escape')
      assert.equal(await detailActions.isVisible(), false)
      assert.equal(await dialog.isVisible(), true)
      assert.equal(await detailMore.evaluate((el) => el === document.activeElement), true)
    }
    await page.keyboard.press('Escape')
    pass(`${viewport.width}×${viewport.height} 固定工具栏、16px间距、状态搜索保持与可见菜单`)
  }
  // Before the first trade, a valid history can contain only unchanged net values.
  await page.route(
    '**/api/huohuo/strategies',
    async (route) => {
      const data = await (await route.fetch()).json()
      const { id } = data.strategies.find((s) => s.name === '银行动量跟踪')
      for (const point of data.strategy_shadow[id].history) point.nav = 1
      const metrics = data.attribution.strategies.find((s) => s.strategy_id === id)
      Object.assign(metrics, { return_pct: 0, max_drawdown_pct: 0 })
      await route.fulfill({ json: data })
    },
    { times: 1 },
  )
  await page.getByLabel('更多页面操作').click()
  await page.getByRole('button', { name: '刷新记录', exact: true }).click()
  await inventory
    .locator('tr')
    .filter({ hasText: '银行动量跟踪' })
    .getByText('0.00%', { exact: true })
    .first()
    .waitFor()
  await page.getByRole('button', { name: '银行动量跟踪', exact: true }).click()
  const flat = dialog.getByRole('img', { name: /模拟累计收益 0\.00%$/ })
  await flat.waitFor()
  await returnColor(dialog.locator('dl dd span').first(), 'neutral')
  const labels = await flat.locator('g text').evaluateAll((nodes) =>
    nodes
      .map((node) => {
        const { top, bottom } = node.getBoundingClientRect()
        return { top, bottom, text: node.textContent }
      })
      .sort((a, b) => a.top - b.top),
  )
  assert.ok(labels.some(({ text }) => text === '0%'))
  assert.ok(
    labels.every((item, i) => !i || item.top >= labels[i - 1].bottom),
    '零收益曲线的纵轴刻度不重叠',
  )
  await page.keyboard.press('Escape')
  pass('模拟收益全为零时仍显示平直走势，纵轴标签可读')
  // A focused field can zoom a phone without changing the CSS layout viewport.
  // Check the hit target before Playwright has a chance to scroll it into view.
  await page.setViewportSize({ width: 430, height: 932 })
  await page.getByRole('button', { name: '新增策略', exact: true }).click()
  const create = page.getByRole('dialog', { name: '保存策略' })
  const formBody = create.locator('[data-detail-body]')
  const preview = create.getByRole('button', { name: '预览策略' })
  const session = await page.context().newCDPSession(page)
  const visibleTarget = (target) =>
    target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const v = window.visualViewport
      return (
        r.top >= v.offsetTop &&
        r.bottom <= v.offsetTop + v.height &&
        r.left >= v.offsetLeft &&
        r.right <= v.offsetLeft + v.width &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      )
    })
  try {
    assert.ok(await preview.isDisabled())
    await create.getByLabel('策略名称').fill('手机表单预览')
    await create.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
    await create.getByRole('option').filter({ hasText: '贵州茅台' }).click()
    const rationale = create.getByLabel('研究假设')
    await rationale.fill('比较快慢均线交叉后的趋势')
    await setPageScale(page, session, 1.5)
    assert.ok(await visibleTarget(rationale), '可见区缩小时，正在填写的研究假设应留在屏幕内')
    assert.ok(await visibleTarget(preview), '输入时主操作不能被挤出可见区')
    await setPageScale(page, session, 16 / 14)
    await formBody.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    assert.ok(await preview.isEnabled())
    assert.ok(await visibleTarget(preview), '放大后滚到底，预览策略仍须完整可点')
    assert.ok(await visibleTarget(create.locator('header > button').first()), '关闭按钮须可点')
    assert.ok(
      await create
        .locator('input:not([type=checkbox]), textarea')
        .evaluateAll((fields) =>
          fields.every((el) => parseFloat(getComputedStyle(el).fontSize) >= 16),
        ),
      '窄屏文本输入不触发自动放大',
    )
    await preview.click()
    const cancel = create.getByRole('button', { name: '暂不执行' })
    await cancel.waitFor()
    assert.ok(await visibleTarget(cancel))
    await cancel.click()
    await create.waitFor({ state: 'hidden' })
    pass('手机放大后的新增策略可预览、取消，全程不提交')
  } finally {
    await session.send('Emulation.resetPageScaleFactor')
    await session.detach()
  }
  const feed = {
    scope: 'a'.repeat(32),
    items: [1, 2].map((n) => ({
      id: 'strategy-dialog-' + n,
      kind: 'test',
      persistent: true,
      created_at: Date.now() / 1000,
      title: '合成提醒 ' + n,
      body: '验证策略窗口不会被提醒遮挡',
    })),
  }
  await page.route('**/api/huohuo/app-notifications*', (route) => route.fulfill({ json: feed }))
  await page.evaluate(() => window.dispatchEvent(new Event('huohuo-attention-changed')))
  const badge = page.locator('[data-huohuo-reminder="collapsed"]')
  await badge.waitFor()
  assert.equal(await badge.innerText(), '2 条提醒')
  assert.ok(await badge.evaluate((el) => !!el.closest('header')))
  await badge.click()
  await page.getByRole('button', { name: '收起这条提醒，事项仍保留' }).click()
  await badge.waitFor()
  const count = await badge.innerText()
  assert.equal(count, '1 条提醒')
  pass('手机策略列表的新提醒收在顶部，手动收起只确认当前一条')
  await page.getByRole('button', { name: '白酒动量候选', exact: true }).click()
  await dialog.getByRole('button', { name: '运行回测', exact: true }).waitFor()
  assert.equal(await badge.isVisible(), false, '提醒应为策略详情让位')
  await dialog.getByRole('button', { name: '运行回测', exact: true }).click()
  await dialog.getByRole('button', { name: '预览回测范围' }).waitFor()
  assert.equal(await badge.isVisible(), false, '提醒角标不应覆盖二级弹窗')
  await page.keyboard.press('Escape')
  assert.equal(await badge.isVisible(), false)
  await page.keyboard.press('Escape')
  await badge.waitFor()
  assert.equal(await badge.innerText(), count)
  pass('提醒为策略详情和子弹窗让位，返回后恢复原数量')
  assert.deepEqual(errors, [])
  pass('浏览器无 pageerror')
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = String(error)
  await page.screenshot({ path: join(out, 'strategy-layout-failure.png'), fullPage: true })
  throw error
} finally {
  await browser.close()
  await writeFile(join(out, 'strategy-layout-report.json'), JSON.stringify(report, null, 2))
}
