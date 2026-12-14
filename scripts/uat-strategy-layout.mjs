// Run against `node scripts/smoke-skills.mjs --serve --strategy`.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve('.')
const out = process.env.HUOHUO_SMOKE_OUT
  ? resolve(process.env.HUOHUO_SMOKE_OUT)
  : join(root, 'artifacts/skills-smoke')
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))

const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.HUOHUO_BROWSER_PATH ??
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
})
const page = await browser.newPage({
  locale: 'zh-CN',
  viewport: { width: 1440, height: 1000 },
  colorScheme: 'light',
})
const errors = []
page.on('pageerror', (error) => errors.push(error.message))
const report = { status: 'not-tested', checks: [], screenshots: [], data: 'synthetic' }
const pass = (name) => report.checks.push({ name, status: 'passed' })

await mkdir(out, { recursive: true })
try {
  await page.goto(runtime.launchUrl)
  await page.locator('#huohuo-boot').waitFor({ state: 'hidden', timeout: 60000 })
  const continueButton = page.getByRole('button', { name: '继续', exact: true })
  if (await continueButton.isVisible().catch(() => false)) {
    await continueButton.click()
    await continueButton.waitFor({ state: 'hidden' })
  }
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
  pass('统一策略表与四节点路线筛选')
  await page.getByRole('button', { name: '收起路线', exact: true }).click()
  assert.equal(
    await page.locator('section[aria-label="我的策略"] [data-strategy-route]').count(),
    0,
  )
  assert.equal(await page.getByRole('button', { name: /^待回测（/ }).count(), 1)
  await page.getByRole('button', { name: '展开路线', exact: true }).click()
  pass('路线与紧凑筛选可切换，不重复显示两套节点')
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
  await dialog.getByRole('button', { name: '查看回测', exact: true }).click()
  const backtestReport = dialog.locator('[data-backtest-report]')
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
  await dialog.getByRole('heading', { name: '模拟交易记录' }).waitFor()
  await dialog.getByRole('button', { name: '进化历史', exact: true }).click()
  await dialog.getByRole('heading', { name: '近期进化记录' }).waitFor()
  await page.keyboard.press('Escape')
  pass('观察仍跟踪，详情分区可访问，不画虚假线性终点')
  await page.getByRole('button', { name: /^已停止（/ }).click()
  await page.getByRole('button', { name: '白酒动量手动停止', exact: true }).click()
  assert.equal(await dialog.locator('[data-route-node="stopped"][aria-current="true"]').count(), 1)
  assert.equal(await dialog.locator('[data-route-evidence="applied"]').count(), 0)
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
        .getByRole('button', { name: '进化历史', exact: true })
        .getAttribute('aria-pressed'),
      'true',
    )
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '白酒动量评估', exact: true }).click()
    await dialog.getByText('建议升级，待你确认', { exact: true }).waitFor()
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
    const trendSvg = dialog.locator('figure svg')
    assert.equal(await trendSvg.getAttribute('preserveAspectRatio'), null)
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
    await page.reload()
    await page.getByRole('button', { name: '验证与演进', exact: true }).click()
    await page.getByRole('heading', { name: '我的策略' }).waitFor()
    assert.equal(await page.locator('dialog[open]').count(), 0)
    pass('信号和进化提醒按策略定位，手动关闭消费定位，刷新不重开')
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

  await page.screenshot({ path: join(out, 'strategy-layout-1440.png'), fullPage: true })
  report.screenshots.push('strategy-layout-1440.png')
  for (const width of [1024, 800, 768, 740, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: join(out, `strategy-layout-${width}.png`), fullPage: true })
    report.screenshots.push(`strategy-layout-${width}.png`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    pass(`${width}px 无页面横向溢出`)
    await page.getByRole('button', { name: '银行动量跟踪', exact: true }).click()
    const body = dialog.locator('[data-detail-body]')
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    const route = dialog.locator('[data-strategy-route]')
    assert.equal(
      await route.locator('[data-route-node="tracking"][aria-current="true"]').count(),
      1,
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
      const rect = await dialog.getByRole('button', { name, exact: true }).boundingBox()
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width)
    }
    await page.keyboard.press('Escape')
    pass(`${width}px 详情与全部分区标签不溢出`)
  }
  const inventory = page.locator('section[aria-label="我的策略"]')
  const toolbar = inventory.locator('[data-inventory-toolbar]')
  const reset = toolbar.locator('[data-reset-filter]')
  const region = inventory.locator('[data-route-region]')
  const toggle = toolbar.getByRole('button', { name: /^(收起|展开)路线$/ })
  const toolbarBoxes = () =>
    toolbar.evaluate((el) =>
      ['[data-reset-filter]', '[data-pending-shortcut]', '[aria-controls]'].map((selector) => {
        const node = el.querySelector(selector)
        if (!node) return null
        const r = node.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }),
    )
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
    const names = await inventory.locator('tbody tr').allTextContents()
    const before = await toolbarBoxes()
    const controls = await toggle.getAttribute('aria-controls')
    assert.equal(controls, await region.getAttribute('id'))
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
    assert.equal(await toggle.evaluate((el) => el === document.activeElement), true)
    const after = await toolbarBoxes()
    for (let i = 0; i < before.length; i++) {
      assert.ok(before[i] && after[i])
      for (const key of ['x', 'y', 'width', 'height'])
        assert.ok(Math.abs(before[i][key] - after[i][key]) <= 1, `工具栏 ${key} 随视图变化`)
    }
    assert.equal(
      await inventory.getByRole('button', { name: /^跟踪中（/ }).getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(await page.getByLabel('搜索策略或证券').inputValue(), '银行')
    assert.deepEqual(await inventory.locator('tbody tr').allTextContents(), names)
    const compact = await region.getByRole('button').evaluateAll((nodes) =>
      nodes.map((el) => {
        const r = el.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width }
      }),
    )
    assert.equal(compact.length, 4)
    if (viewport.width <= 390) {
      assert.ok(Math.abs(compact[0].y - compact[1].y) <= 1)
      assert.ok(compact[2].y > compact[0].y)
    }
    const area = await region.boundingBox(),
      table = await inventory.locator('table').boundingBox()
    assert.ok(area && table && Math.abs(table.y - area.y - area.height - 16) <= 1)
    await toggle.click()
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
    assert.equal(
      await inventory.getByRole('button', { name: /^跟踪中（/ }).getAttribute('aria-pressed'),
      'true',
    )
    assert.equal(await page.getByLabel('搜索策略或证券').inputValue(), '银行')
    assert.deepEqual(await inventory.locator('tbody tr').allTextContents(), names)
    const route = region.locator('[data-strategy-route]')
    await page.waitForFunction(() => {
      const el = document.querySelector('section[aria-label="我的策略"] [data-strategy-route]')
      return el && el.getBoundingClientRect().width < 568 === el.hasAttribute('data-mobile')
    })
    if (viewport.width >= 690) assert.equal(await route.getAttribute('data-mobile'), null)
    const railBoxes = await route.locator('[data-route-node]').evaluateAll((nodes) =>
      nodes.map((node) => {
        const r = node.getBoundingClientRect()
        return { x: r.x, y: r.y, width: r.width, height: r.height }
      }),
    )
    assert.equal(railBoxes.length, 4)
    assert.ok(railBoxes.every((r) => r.x >= 0 && r.x + r.width <= viewport.width))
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
    if (viewport.width <= 390) {
      const actions = await page
        .locator('[data-strategy-page-actions] > button')
        .evaluateAll((nodes) =>
          nodes.map((el) => {
            const r = el.getBoundingClientRect()
            return { y: r.y, height: r.height }
          }),
        )
      assert.equal(actions.length, 4)
      assert.ok(
        Math.abs(actions[0].y - actions[1].y) <= 1 &&
          Math.abs(actions[2].y - actions[3].y) <= 1 &&
          actions[2].y > actions[0].y,
      )
      assert.ok(actions.every((r) => r.height >= 40))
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
        await dialog
          .locator('[data-detail-body]')
          .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      )
      await detailMore.click()
      assert.equal(await detailActions.isVisible(), false)
    }
    await page.keyboard.press('Escape')
    pass(`${viewport.width}×${viewport.height} 固定工具栏、16px间距、状态搜索保持与可见菜单`)
  }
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
