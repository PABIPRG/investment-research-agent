// Read-only UI cases for a mixed list. The real create/edit and quote flows run against SQLite separately.
import assert from 'node:assert/strict'
import { selectSetting } from './uat-source-controls.mjs'

export async function verifyMandatePresentation({
  page,
  card,
  dialog,
  button,
  shot,
  closeDetails,
}) {
  const endpoint = '**/api/huohuo/mandate-summaries'
  const response = await page.request.get(
    new URL('/api/huohuo/mandate-summaries', page.url()).href,
    { maxRedirects: 0 },
  )
  assert.equal(response.status(), 200)
  const {
    items: [sample],
  } = await response.json()
  const make = (name, code, status = 'tracking') => ({
    ...sample,
    display_name: name,
    mandate: { ...sample.mandate, mandate_id: 'demo-' + code, status },
    executions: [],
    results: [],
    decisions: [],
    source_check: null,
    failure_handling: null,
    active_execution: false,
    monitoring: {
      enabled: true,
      state: 'calendar_unavailable',
      interval_seconds: 60,
      detail: '交易日历暂不可用',
    },
    revision: {
      ...sample.revision,
      basis: {
        entity_confirmation: {
          entity_type_code: sample.revision.basis?.entity_confirmation?.entity_type_code,
          label: name,
        },
      },
      scope: { ...sample.revision.scope, entity_id: 'SEC:CN:A:' + code },
      goal: '股价不高于 28.8498 元时提醒一次',
      contact_policy: { mode: 'condition', channels: ['app'] },
    },
    effective_rule: {
      mode: 'condition',
      condition: { type: 'numeric', metric: 'price', operator: '<=', threshold: 28.8498 },
      notify_on: 'first_entry',
    },
  })
  const quote = make('示例科技', '688825')
  const pending = make('示例光学', '600002')
  pending.monitoring = {
    enabled: false,
    status: 'waiting_for_binding',
    interval_seconds: 60,
    detail: '等待确认',
  }
  pending.source_agreement = {
    key: 'mandate/demo-600002',
    status: 'waiting_for_binding',
    version: 0,
  }
  pending.revision.goal = '股价不高于 72.6915 元时提醒'
  pending.effective_rule.condition.threshold = 72.6915
  pending.position_risk = { kind: 'stop_loss', basis_cost: 80, resolved_price: 72.6915 }
  const report = make('示例电器', '600003')
  report.execution_mode = 'research'
  report.revision.goal = '对比前后两期应收账款和经营现金流，看看回款有没有改善'
  report.revision.scope = {
    ...report.revision.scope,
    operation: 'financial_summary',
    metric: '经营活动产生的现金流量净额',
    period: '20260930',
  }
  report.revision.triggers = [{ hook_type: 'financial.summary_changed' }]
  report.dependencies = []
  report.effective_rule = {
    mode: 'condition',
    condition: { type: 'semantic', claim: '回款情况有重要变化' },
  }
  report.monitoring = { enabled: true, detail: '每 30 分钟检查财务摘要内容版本' }
  const schedule = make('示例股份', '600004')
  schedule.execution_mode = 'research'
  schedule.revision.scope.operation = 'news'
  schedule.revision.goal = '汇总今天和公司有关的新闻，标明消息来源'
  schedule.revision.contact_policy = {
    mode: 'scheduled_delivery',
    channels: ['app'],
    schedule: { cron: '30 16 * * *', timezone: 'Asia/Shanghai' },
  }
  schedule.effective_rule = { mode: 'scheduled_delivery', time: '16:30', trading_days_only: true }
  schedule.monitoring = { enabled: false, detail: '按日程执行' }
  schedule.schedules = [
    { enabled: true, timezone: 'Asia/Shanghai', next_due_at: '2026-12-29T08:30:00Z' },
  ]
  const paused = make('示例材料', '600005', 'paused')
  paused.revision.goal = '股价不低于 19.85 元时提醒'
  paused.effective_rule.condition = {
    ...paused.effective_rule.condition,
    operator: '>=',
    threshold: 19.85,
  }
  const items = [paused, report, quote, pending, schedule]
  const detailEndpoint = /\/api\/huohuo\/mandate-summary\?id=demo-/
  await page.route(detailEndpoint, (route) => {
    const id = new URL(route.request().url()).searchParams.get('id')
    return route.fulfill({ json: items.find((item) => item.mandate.mandate_id === id) })
  })
  await page.route(endpoint, (route) => route.fulfill({ json: { items } }))
  try {
    await button('全部').click()
    await button('刷新记录').click()
    await card.first().getByText('股价不高于 72.6915 元', { exact: true }).waitFor()
    assert.equal(await card.count(), 5)
    assert.match(await card.last().innerText(), /已暂停/)
    assert.doesNotMatch((await card.allInnerTexts()).join(' '), /CNY|条件满足时联系|执行与联系规则/)
    const filters = page.getByRole('group', { name: '按委托状态筛选' })
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.mouse.move(0, 0)
    await shot('mixed-list', page.getByRole('list', { name: '委托列表' }))
    const open = (name) =>
      card.filter({ hasText: name }).getByRole('button', { name: /详情$/ }).click()
    // A late receipt for one card cannot replace the next selection or enable stale commands.
    const slow = /\/mandate-summary\?id=demo-688825$/
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    await page.route(
      slow,
      async (route) => {
        await gate
        await route.fulfill({ status: 503, json: { detail: '上一条读取失败' } })
      },
      { times: 1 },
    )
    const pendingRead = page.waitForRequest(slow)
    try {
      await open('示例科技')
      const request = await pendingRead
      await dialog.getByText('股价不高于 28.8498 元', { exact: true }).waitFor()
      assert.ok(await dialog.getByRole('button', { name: '修改约定' }).isDisabled())
      const cancelled = page.waitForEvent('requestfailed', { predicate: (r) => r === request })
      await closeDetails()
      await open('示例电器')
      release()
      await cancelled
      await dialog
        .getByText(/回款情况有重要变化/)
        .first()
        .waitFor()
      assert.doesNotMatch(await dialog.innerText(), /示例科技|上一条读取失败/)
      await closeDetails()
    } finally {
      release()
    }
    const search = page.getByRole('searchbox', { name: '搜索委托' })
    const panel = page.getByRole('region', { name: '持续跟进', exact: true })
    const trigger = page.getByRole('combobox', { name: '跟进方式' })
    await page.setViewportSize({ width: 1024, height: 768 })
    await shot('mandates-tablet', panel)
    await page.setViewportSize({ width: 1400, height: 900 })
    await search.fill('ＳＨ６８８８２５')
    assert.equal(await card.count(), 1)
    assert.match(await card.innerText(), /示例科技/)
    await page.getByText('找到 1 项', { exact: true }).waitFor()
    await filters.getByRole('button', { name: '需我处理', exact: true }).click()
    assert.equal(await card.count(), 0)
    await button('清除筛选').click()
    assert.equal(await search.inputValue(), 'ＳＨ６８８８２５')
    assert.equal(await card.count(), 1)
    await open('示例科技')
    await dialog.getByText('股价不高于 28.8498 元', { exact: true }).waitFor()
    assert.match(await dialog.innerText(), /应用内提醒一次/)
    assert.match(await dialog.innerText(), /暂时无法判断是否到价/)
    await shot('mixed-price', dialog)
    await closeDetails()
    assert.equal(await search.inputValue(), 'ＳＨ６８８８２５')
    await search.fill('电器 现金流量净额')
    await card.getByText(/指标 · 经营活动产生的现金流量净额/).waitFor()
    assert.equal(await card.count(), 1)
    await page.mouse.move(0, 0)
    await shot('mandates-search', panel)
    await trigger.click()
    await page.getByRole('option', { name: '定时交付（0）' }).waitFor()
    await page.keyboard.press('Escape')
    await search.fill('回款 客户集中度')
    await button('清空搜索').click()
    assert.equal(await search.inputValue(), '')
    assert.equal(await card.count(), 5)
    await search.fill('示例 回款')
    await button('刷新记录').click()
    await page.getByRole('button', { name: '刷新记录', disabled: false }).waitFor()
    assert.equal(await search.inputValue(), '示例 回款')
    assert.equal(await card.count(), 1)
    await open('示例电器')
    await dialog.getByRole('button', { name: '研究记录', exact: true }).waitFor()
    assert.match(await dialog.innerText(), /2026-09-30/)
    assert.match(await dialog.innerText(), /回款情况有重要变化/)
    await shot('mixed-research', dialog)
    await closeDetails()
    await search.press('Escape')
    assert.equal(await card.count(), 5)
    await selectSetting(trigger, 'scheduled_delivery')
    assert.equal(await card.count(), 1)
    assert.equal(await filters.getByRole('button', { name: '需我处理', exact: true }).count(), 1)
    await open('示例股份')
    const text = await dialog.innerText()
    assert.match(text, /每个交易日 16:30/)
    assert.doesNotMatch(text, /提醒条件|检查频率/)
    await closeDetails()
    await selectSetting(trigger, 'all')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await shot('mixed-phone', page.getByRole('list', { name: '委托列表' }))
    await search.fill('600002 止损')
    assert.equal(await card.count(), 1)
    await card.getByRole('button', { name: '选择资料源' }).waitFor()
    await shot('mandates-search-phone', panel)
    await page.setViewportSize({ width: 320, height: 640 })
    await shot('mandates-search-small', panel)
    await search.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await open('示例科技')
    await shot('mixed-price-phone', dialog)
    await dialog.getByRole('link', { name: '管理提醒方式' }).click()
    await page.getByRole('heading', { name: '提醒方式', exact: true }).waitFor()
    await dialog.waitFor({ state: 'hidden' })
  } finally {
    await page.unroute(endpoint)
    await page.unroute(detailEndpoint)
  }
}
