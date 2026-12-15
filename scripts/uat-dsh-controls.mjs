// Run against smoke-skills --serve --business --activity, never a normal profile.
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { controlBrowser, theme } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/dsh-controls-uat')
const desktop = { width: 1196, height: 879 }
const { browser, page, button, enter, errors } = await controlBrowser(out, desktop)
const dialog = page.locator('dialog[open]')
const master = page.getByRole('switch', { name: '切换提醒总开关' })
const shot = (name) => page.screenshot({ path: join(out, name + '.png') })
async function visit(name) {
  await page
    .locator('[data-huohuo-navigation] nav:visible')
    .getByRole('button', { name: new RegExp('^' + name) })
    .click()
}
async function close() {
  await dialog.locator('header > button').first().click()
  await dialog.waitFor({ state: 'hidden' })
}

async function activity() {
  await visit('动态')
  const views = page.getByRole('navigation', { name: '动态视图' })
  const active = views.getByRole('button', { pressed: true })
  await theme(active, { color: 'state-business-primary' })
  await theme(views.locator('[data-sliding-pill]'), { backgroundColor: 'state-business-primary' })
  const filters = page.getByRole('group', { name: '筛选最新变化' })
  await filters.getByRole('button', { name: '研究结果' }).click()
  await page.mouse.move(0, 0)
  await theme(filters.getByRole('button', { pressed: true }), {
    color: 'label-primary',
    backgroundColor: 'interactive-bg-hover',
  })
  await views.getByRole('button', { name: '历史记录' }).click()
  await page.getByRole('group', { name: '筛选历史记录' }).waitFor()
  await views.getByRole('button', { name: '最新变化' }).click()
}

async function mandates() {
  await visit('我的委托')
  const views = page.getByRole('navigation', { name: '研究记录类型' })
  await theme(views.getByRole('button', { pressed: true }), { color: 'state-business-primary' })
  await views.getByRole('button', { name: '一次性研究' }).click()
  await views.getByRole('button', { name: '持续跟进' }).click()
  const cards = page.getByRole('list', { name: '委托卡片' })
  const item = cards.getByRole('listitem').filter({ hasText: '待补充' }).first()
  assert.equal(await item.getByText('待补充', { exact: true }).getAttribute('data-tone'), 'warning')
  await item.getByRole('button', { name: '详情', exact: true }).click()
  const nav = dialog.getByRole('navigation', { name: '委托详情分区' })
  await theme(nav.getByRole('button', { pressed: true }), { color: 'state-business-primary' })
  assert.equal(
    await dialog.getByText('待补充', { exact: true }).getAttribute('data-tone'),
    'warning',
  )
  for (const tab of await nav.getByRole('button').all()) {
    await tab.click()
    assert.equal(await tab.getAttribute('aria-pressed'), 'true')
  }
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize(desktop)
  await close()
}

async function forms(scheme) {
  await visit('持仓与自选')
  await button('添加持仓').first().click()
  await dialog.locator('[aria-haspopup="dialog"]').click()
  const calendar = dialog.getByRole('dialog', { name: '选择日期与时间' })
  const selected = calendar.locator('[aria-selected="true"]')
  await selected.first().waitFor()
  assert.equal(await selected.count(), 1)
  await theme(selected, { color: 'label-primary', backgroundColor: 'button-ghost-active-fill' })
  await calendar.getByRole('button', { name: /调整时分/ }).click()
  assert.equal(await selected.count(), 2)
  for (const item of await selected.all()) {
    await theme(item, { color: 'label-primary', backgroundColor: 'button-ghost-active-fill' })
  }
  await calendar.getByRole('button', { name: '确定' }).click()
  await calendar.waitFor({ state: 'hidden' })
  await close()
  await page.getByRole('tab', { name: '风险偏好', exact: true }).click()
  await button('填写风险偏好问卷').click()
  const trigger = dialog.getByRole('combobox').nth(1)
  await trigger.click()
  const options = dialog.getByRole('listbox')
  const placeholder = options.getByRole('option', { name: '请选择' })
  assert.equal(await placeholder.getAttribute('aria-disabled'), 'true')
  assert.equal(await options.getByRole('option', { selected: true }).count(), 0)
  assert.equal(await placeholder.locator('svg').count(), 0)
  await shot('questionnaire-' + scheme)
  await page.keyboard.press('Escape')
  await page.mouse.move(0, 0)
  await trigger.press('ArrowDown')
  assert.ok(await trigger.evaluate((el) => el.matches(':focus-visible')))
  await theme(trigger, { borderTopColor: 'state-business-primary' })
  await trigger.press('Enter')
  assert.match(await trigger.innerText(), /3\s*个月以内/)
  await trigger.press('ArrowDown')
  const chosen = options.getByRole('option', { selected: true })
  assert.equal(await chosen.locator('svg').count(), 1)
  await theme(chosen.locator('button'), {
    color: 'label-primary',
    backgroundColor: 'interactive-bg-hover',
  })
  await trigger.press('Escape')
  await trigger.click()
  await options.getByRole('option', { name: '半年到1年' }).click()
  await options.waitFor({ state: 'hidden' })
  assert.match(await trigger.innerText(), /半年到1年/)
  await close()

  await visit('验证与演进')
  await button('策略包').click()
  const builtin = dialog.getByRole('listitem').filter({ hasText: '官方内置' }).first()
  await builtin.getByText('已启用', { exact: true }).waitFor()
  assert.equal(await page.locator('[data-huohuo-reminder]:visible').count(), 0)
  assert.equal(await builtin.getByRole('button', { name: /停用|卸载/ }).count(), 0)
  await page.setViewportSize({ width: 320, height: 710 })
  assert.ok(await builtin.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('strategy-pack-' + scheme)
  await page.setViewportSize(desktop)
  await close()
  await button('建立第一项策略').click()
  const tabs = dialog.getByRole('tablist', { name: '持仓或自选来源' })
  const holdings = tabs.getByRole('tab', { name: /我的持仓/ })
  const watchlist = tabs.getByRole('tab', { name: /我的自选/ })
  assert.equal(await watchlist.getAttribute('tabindex'), '-1')
  await holdings.press('ArrowRight')
  await theme(watchlist, { color: 'label-primary' })
  assert.equal(await watchlist.getAttribute('aria-selected'), 'true')
  assert.equal(
    await watchlist.getAttribute('aria-controls'),
    await dialog.getByRole('tabpanel').getAttribute('id'),
  )
  await watchlist.press('Home')
  assert.equal(await holdings.getAttribute('aria-selected'), 'true')
  const manual = dialog.locator('summary').filter({ hasText: '没有搜索到' })
  await theme(manual, { color: 'label-secondary' })
  await manual.click()
  assert.ok(await manual.evaluate((el) => el.parentElement.open))
  await manual.click()
  await page.setViewportSize({ width: 320, height: 710 })
  await shot('strategy-compact-' + scheme)
  assert.equal(await page.locator('[data-huohuo-reminder]:visible').count(), 0)
  assert.ok(
    await tabs.evaluate(
      (el) =>
        el.getBoundingClientRect().right <= el.closest('dialog').getBoundingClientRect().right,
    ),
  )
  await page.setViewportSize(desktop)
  await close()
}

async function channels(scheme) {
  await visit('提醒方式')
  const app = page.getByRole('article', { name: '应用内' })
  await app.waitFor()
  for (const width of [1196, 1440, 1102, 918, 680, 390, 320]) {
    await page.setViewportSize({ ...desktop, width })
    const { wide, top, bottom, overflow } = await app.evaluate((el) => {
      const center = (node) => {
        const rect = node.getBoundingClientRect()
        return rect.top + rect.height / 2
      }
      return {
        wide: el.clientWidth > 750,
        top: [
          el.querySelector('strong'),
          el.querySelector('[data-tone]'),
          el.querySelector(':scope > span'),
          el.querySelector('button'),
        ].map(center),
        bottom: [el.querySelector('p'), el.lastElementChild].map(center),
        overflow: [...el.parentElement.querySelectorAll('article')].some(
          (item) => item.scrollWidth > item.clientWidth + 1,
        ),
      }
    })
    assert.equal(overflow, false, '渠道行溢出 ' + width)
    if (wide)
      for (const line of [top, bottom])
        assert.ok(Math.max(...line) - Math.min(...line) <= 1, '渠道行未对齐 ' + width)
  }
  await page.setViewportSize(desktop)
  await shot('channels-' + scheme)
  await button('配置应用内').click()
  const toggle = dialog.getByRole('switch')
  const initial = await toggle.getAttribute('aria-checked')
  await toggle.press('Space')
  assert.notEqual(await toggle.getAttribute('aria-checked'), initial)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await button('配置应用内').click()
  assert.equal(await toggle.getAttribute('aria-checked'), initial)
  await close()
  await page.locator('main:visible').getByRole('button', { name: '设置', exact: true }).click()
  await dialog.getByRole('switch', { name: '开启每日静默时段' }).click()
  await dialog.locator('button[aria-haspopup="dialog"]').first().click()
  const time = dialog.getByRole('dialog', { name: '选择时间' })
  await theme(time.getByRole('listbox', { name: '小时' }).getByRole('option', { selected: true }), {
    color: 'label-primary',
    backgroundColor: 'button-ghost-active-fill',
  })
  await time.getByRole('button', { name: '确定' }).click()
  await time.waitFor({ state: 'hidden' })
  await close()
  await button('配置邮件').click()
  const radios = dialog.getByRole('radiogroup', { name: '加密方式' }).getByRole('radio')
  await radios.first().press('ArrowRight')
  assert.ok(await radios.nth(1).isChecked())
  await theme(radios.nth(1), { accentColor: 'brand-primary' })
  await close()
}

async function persistence() {
  const initial = await master.getAttribute('aria-checked')
  await page.route(
    '**/api/huohuo/notification-config',
    (route) =>
      route.fulfill({
        status: 503,
        json: { detail: '受控保存失败' },
      }),
    { times: 1 },
  )
  await master.press('Space')
  await page.getByRole('alert').filter({ hasText: '受控保存失败' }).waitFor()
  assert.equal(await master.getAttribute('aria-checked'), initial)
  assert.ok(await master.isEnabled())
  for (const value of [initial === 'true' ? 'false' : 'true', initial]) {
    await master.press('Space')
    await page.waitForFunction(
      (expected) =>
        document
          .querySelector('[role="switch"][aria-label="切换提醒总开关"]:enabled')
          ?.getAttribute('aria-checked') === expected,
      value,
    )
    await page.reload()
    await visit('提醒方式')
    assert.equal(await master.getAttribute('aria-checked'), value)
  }
}

try {
  await enter()
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction(
      (dark) => document.body.hasAttribute('data-ds-dark-theme') === dark,
      colorScheme === 'dark',
    )
    await activity()
    await mandates()
    console.log('passed:', colorScheme, '视图、筛选、委托状态和详情分区')
    await forms(colorScheme)
    console.log('passed:', colorScheme, '日期、问卷、内置策略包、策略来源和手工录入')
    await channels(colorScheme)
    console.log('passed:', colorScheme, '渠道对齐、开关、静默时段和邮件')
  }
  await persistence()
  assert.deepEqual(errors, [])
  console.log('passed: 受控保存失败后保留原值，重试成功并在刷新后恢复原值')
} catch (error) {
  await shot('controls-failure').catch(() => {})
  throw error
} finally {
  await browser.close()
}
