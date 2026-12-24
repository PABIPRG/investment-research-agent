/** A fresh local --serve --sources fixture. Exercise DSH with and without reduced motion. */
import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { controlBrowser } from './uat-dsh-browser.mjs'
import {
  blockSource,
  connectionRow,
  openCoverage,
  sourceTab,
  switchSource,
} from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
const { page, button, enter, errors, browser } = await controlBrowser(
  out,
  { width: 1250, height: 820 },
  { reducedMotion: 'no-preference' },
)
const region = page.getByRole('region', { name: '行情与基础数据源' })
const table = region.getByRole('table', { name: '市场覆盖情况' })
const cell = (market, cap = '日线行情') =>
  table.getByRole('button', { name: market + ' · ' + cap, exact: true })
const tab = (name) => sourceTab(page, name)
const shot = (name) =>
  page.screenshot({ path: join(out, 'interaction-' + name + '.png'), animations: 'disabled' })
const samples = async () =>
  (await readFile(join(runtime.instance, 'samples.jsonl'), 'utf8').catch(() => '')).trim()
const writes = []
page.on('request', (req) => {
  if (
    req.method() === 'POST' &&
    new URL(req.url()).pathname.endsWith('/api/huohuo/data-plane-command')
  ) {
    const c = req.postDataJSON().command
    writes.push([
      c.action,
      c.connection_id ?? c.upstream ?? c.upstreams?.map((u) => u.upstream),
      c.enabled,
    ])
  }
})
async function settled() {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  await page.waitForFunction(() =>
    document
      .querySelector('[aria-label="行情与基础数据源"]')
      ?.getAnimations({ subtree: true })
      .every((a) => a.playState !== 'running'),
  )
}
async function movement(target, action, animate = true) {
  await target.scrollIntoViewIfNeeded()
  await settled()
  const top = await target.evaluate((b) => b.getBoundingClientRect().top)
  // Observe actual height changes instead of relying on a full-speed frame counter.
  await target.evaluate((b) => {
    const row = b.closest('tr')
    const read = () =>
      row.nextElementSibling?.querySelector('td[colspan]')?.getBoundingClientRect().height ?? 0
    const sizes = new Set([read()])
    const observer = new ResizeObserver(() => sizes.add(read()))
    observer.observe(row.closest('table'))
    window.finishCoverage = () => {
      observer.disconnect()
      sizes.add(read())
      return sizes.size
    }
  })
  await action()
  await settled()
  const result = await target.evaluate((b) => ({
    positions: window.finishCoverage(),
    top: b.getBoundingClientRect().top,
  }))
  assert.ok(Math.abs(result.top - top) <= 1, '选中的行移动了 ' + (result.top - top) + ' 像素')
  if (animate) assert.ok(result.positions > 2, '详情没有经过中间高度')
  else assert.equal(result.positions, 2, '减少动态效果时应直接切换')
}
async function motion(width, height) {
  await page.setViewportSize({ width, height })
  await page.emulateMedia({ colorScheme: width === 320 ? 'dark' : 'light' })
  await tab('市场覆盖')
  const main = cell('沪深'),
    hk = cell('港股')
  await main.waitFor()
  await settled()
  await movement(main, () => main.click())
  await shot('open-' + width)
  await movement(hk, () => hk.click())
  await movement(hk, () => button('收起').click())
  assert.ok(await hk.evaluate((b) => b === document.activeElement))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await movement(main, () => main.press('Enter'), false)
  await main.press('Enter')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await table.evaluate(async (grid) => {
    for (const label of [
      '沪深 · 日线行情',
      '港股 · 公司公告',
      '沪深 · 日线行情',
      '沪深 · 日线行情',
      '北交所 · 日线行情',
      '港股 · 日线行情',
    ]) {
      grid.querySelector('button[aria-label="' + label + '"]').click()
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  })
  await settled()
  assert.equal(await table.locator('td[colspan]').count(), 1)
  assert.equal(await table.locator('button[aria-expanded=true]').count(), 1)
  assert.equal(await hk.getAttribute('aria-expanded'), 'true')
  await hk.click()
  await settled()
  const low = cell('港股', '港币柜台历史行情')
  await low.click()
  await settled()
  assert.ok(
    await low.evaluate((b) => {
      const r = b.getBoundingClientRect()
      const h = document
        .getElementById(b.getAttribute('aria-controls'))
        .querySelector('h3')
        .getBoundingClientRect()
      return [r, h].every(
        (rect) =>
          document
            .elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
            ?.closest('table') === b.closest('table'),
      )
    }),
    '靠近底部时应保留选中行并露出详情标题',
  )
  await button('收起').click()
  await settled()
  assert.equal(await table.locator('td[colspan]').count(), 0)
  assert.ok(await table.evaluate((grid) => grid.scrollWidth <= grid.clientWidth + 1))
  await tab('我的数据源')
  console.log('通过', width, '像素展开、同一行切换、收起、减少动态效果、快速改选和底部定位')
}
const trigger = region.getByRole('button', { name: '屏蔽指定来源', exact: true })
const picker = page.getByRole('dialog', { name: '屏蔽指定来源', exact: true })
const entry = (name) => picker.getByRole('checkbox', { name, exact: true })
const blockTwo = picker.getByRole('button', { name: '屏蔽 2 项', exact: true })
const unblock = (name) => region.getByRole('button', { name: '解除屏蔽' + name, exact: true })
const filter = picker.getByRole('searchbox')
async function checkPicker(width) {
  const before = writes.length
  await trigger.click()
  await picker.waitFor()
  assert.equal(await picker.getByRole('radio').count(), 0)
  await entry('新浪').waitFor()
  assert.equal(await picker.getByRole('switch').count(), 0)
  assert.ok(await picker.getByRole('button', { name: '确认屏蔽' }).isDisabled())
  await entry('新浪').press('Space')
  assert.ok(await entry('新浪').isChecked())
  assert.match(await entry('新浪').evaluate((el) => el.labels[0].innerText), /会影响 2 项服务/)
  await picker.getByText('新浪/腾讯公开行情、AKShare 聚合公开接口', { exact: true }).waitFor()
  await picker.getByRole('button', { name: '屏蔽新浪' }).waitFor()
  await picker.getByText('腾讯', { exact: true }).click()
  await blockTwo.waitFor()
  assert.ok(await entry('新浪').isChecked())
  assert.ok(await entry('腾讯').isChecked())
  await picker.getByText('共影响 3 项服务', { exact: true }).waitFor()
  assert.ok(
    await picker.evaluate((d) =>
      [d, ...d.querySelectorAll('[data-detail-body]')].every(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      ),
    ),
  )
  await shot('picker-' + width)
  await filter.fill('不存在的数据服务')
  await picker.getByText('没有匹配的来源或服务').waitFor()
  await picker.getByText(/已选.*新浪、腾讯/).waitFor()
  assert.ok(await blockTwo.isEnabled())
  await filter.fill('akshare')
  await entry('新浪').waitFor()
  assert.equal(await entry('新浪').isChecked(), true)
  assert.equal(await entry('Tushare').count(), 0)
  await entry('新浪').uncheck()
  await picker.getByRole('button', { name: '屏蔽腾讯' }).waitFor()
  await filter.fill('港交所')
  await entry('港交所').check()
  await blockTwo.waitFor()
  await filter.fill('')
  assert.equal(await picker.getByRole('checkbox', { checked: true }).count(), 2)
  await picker.getByRole('button', { name: '取消' }).click()
  await picker.waitFor({ state: 'hidden' })
  assert.equal(writes.length, before)
  assert.ok(await trigger.evaluate((b) => document.activeElement === b))
}
async function switches() {
  const conn = connectionRow(region, '新浪/腾讯公开行情')
  const aggregate = connectionRow(region, 'AKShare 聚合公开接口')
  const view = async (all) => {
    await tab('市场覆盖')
    const panel = await openCoverage(region, '沪深', '日线行情')
    await settled()
    const rows = panel.getByRole('listitem').filter({ hasText: '实际来源 · 新浪' })
    assert.equal(await rows.count(), 2)
    if (all) {
      assert.equal(await rows.getByText('来源已屏蔽', { exact: true }).count(), 2)
      assert.equal(await rows.getByText(/已屏蔽的来源/).count(), 2)
      await shot('blocked-market')
    } else {
      await rows.filter({ hasText: '新浪/腾讯' }).getByText('已停用', { exact: true }).waitFor()
      await rows.filter({ hasText: 'AKShare' }).getByText('允许本地查询', { exact: true }).waitFor()
    }
    await tab('我的数据源')
  }
  await trigger.waitFor()
  await switchSource(conn, false)
  await view(false)
  await switchSource(conn, true)
  await checkPicker(1250)
  await blockSource(region, '新浪')
  for (const item of [conn, aggregate]) {
    assert.equal(await item.getByRole('switch').getAttribute('aria-checked'), 'true')
    await item.getByText('已屏蔽新浪').waitFor()
  }
  await region.getByRole('heading', { name: '已屏蔽的来源' }).waitFor()
  await shot('blocked')
  await view(true)
  await region.getByRole('button', { name: '添加屏蔽来源' }).click()
  assert.equal(await entry('新浪').count(), 0)
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  await unblock('新浪').click()
  await trigger.waitFor()
  assert.equal(await aggregate.getByText('已屏蔽新浪').count(), 0)
  assert.equal(await region.getByRole('heading', { name: '已屏蔽的来源' }).count(), 0)
  console.log('通过 停用单条服务、屏蔽共享来源、按服务筛选、取消、市场提示和解除屏蔽')
}

async function multipleSources() {
  const before = writes.length
  await trigger.click()
  assert.equal(await picker.getByRole('checkbox', { checked: true }).count(), 0)
  await filter.fill('sina')
  await entry('新浪').check()
  await filter.fill('tencent')
  assert.equal(await entry('新浪').count(), 0)
  await entry('腾讯').check()
  await picker.getByText(/已选.*新浪、腾讯/).waitFor()
  await picker.getByText('共影响 3 项服务', { exact: true }).waitFor()
  await shot('two-filtered')
  await blockTwo.click()
  await picker.waitFor({ state: 'hidden' })
  await unblock('新浪').waitFor()
  await unblock('腾讯').waitFor()
  assert.deepEqual(writes.slice(before), [['upstream', ['sina', 'tencent'], false]])
  await shot('batch-saved')
  await unblock('腾讯').click()
  await unblock('腾讯').waitFor({ state: 'detached' })
  await unblock('新浪').waitFor()
  await unblock('新浪').click()
  await trigger.waitFor()
  console.log('通过 跨搜索保留勾选，单次批量屏蔽，单独解除保留另一项')
}

async function interruptedSave() {
  const before = writes.length
  await trigger.click()
  const boxes = await picker.getByRole('checkbox').all()
  for (const box of boxes) await box.check()
  const review = picker.locator('summary').filter({ hasText: '已选 ' + boxes.length + ' 项' })
  await review.click()
  const selection = picker.locator('details[open]')
  await selection.waitFor()
  const names = await selection.innerText()
  for (const box of boxes) assert.ok(names.includes(await box.getAttribute('aria-label')))
  await shot('review-all')
  await review.click()
  await picker.getByRole('button', { name: '取消' }).click()
  await trigger.click()
  await entry('新浪').check()
  await entry('腾讯').check()
  const path = '**/api/huohuo/data-plane-command'
  await page.route(path, (route) => route.abort('failed'), { times: 1 })
  await blockTwo.click()
  await picker
    .getByRole('alert')
    .filter({ hasText: /所选来源没有变化/ })
    .waitFor()
  assert.equal(await picker.getByRole('checkbox', { checked: true }).count(), 2)
  assert.equal(writes.length, before + 1)
  await shot('connection-failure')
  // Commit the actual write, but simulate dropping its response on the way back.
  await page.route(
    path,
    async (route) => {
      assert.equal((await route.fetch()).status(), 200)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await blockTwo.click()
  await picker.waitFor({ state: 'hidden' })
  for (const name of ['新浪', '腾讯']) await unblock(name).waitFor()
  assert.equal(writes.length, before + 2)
  for (const name of ['新浪', '腾讯']) {
    await unblock(name).click()
    await unblock(name).waitFor({ state: 'detached' })
  }
  await trigger.waitFor()
  console.log('通过 展开核对全部选择，断网未保存保留勾选，回执丢失则读回状态，不自动重发')
}

async function competingChange() {
  await trigger.click()
  await entry('巨潮资讯').check()
  await entry('新浪').check()
  const other = await controlBrowser(out, { width: 1250, height: 820 })
  try {
    await other.enter()
    await other.button('设置').first().click()
    await other.button('资料源').first().click()
    await blockSource(other.page.getByRole('region', { name: '行情与基础数据源' }), '新浪')
    assert.deepEqual(other.errors, [])
  } finally {
    await other.browser.close()
  }
  const before = writes.length
  await blockTwo.click()
  await picker
    .getByRole('alert')
    .filter({ hasText: /名单已刷新/ })
    .waitFor()
  await entry('新浪').waitFor({ state: 'detached' })
  assert.equal(await entry('巨潮资讯').isChecked(), false)
  assert.equal(writes.length, before + 1)
  assert.ok(await picker.getByRole('button', { name: '确认屏蔽' }).isDisabled())
  await shot('conflict')
  await picker.getByRole('button', { name: '取消' }).click()
  await unblock('新浪').waitFor()
  assert.equal(await unblock('巨潮资讯').count(), 0)
  assert.equal(
    await region
      .getByRole('alert')
      .filter({ hasText: /名单已刷新/ })
      .count(),
    0,
  )
  await blockSource(region, 'Tushare')
  await unblock('新浪').waitFor()
  await shot('two-blocks')
  await unblock('Tushare').click()
  await unblock('Tushare').waitFor({ state: 'detached' })
  await unblock('新浪').waitFor()
  const account = connectionRow(region, 'Tushare Pro BYOK')
  await account.getByText('已停用', { exact: true }).waitFor()
  await account.getByText('待配置凭据', { exact: true }).waitFor()
  await unblock('新浪').click()
  await trigger.waitFor()
  console.log('通过 拦截旧窗口提交，按最新名单继续。解除单项保留其他屏蔽，不自动开启服务')
}
try {
  page.setDefaultTimeout(5500)
  await enter()
  await page.locator('[data-huohuo-account]').getByText('20.00', { exact: true }).first().waitFor()
  await button('设置').first().click()
  await button('资料源').first().click()
  await button('添加数据源').waitFor()
  await region.getByRole('heading', { name: '数据服务', exact: true }).waitFor()
  await trigger.waitFor()
  await shot('empty')
  const initial = await samples()
  await motion(1250, 820)
  assert.equal(writes.length, 0)
  await switches()
  await motion(390, 844)
  await checkPicker(390)
  await motion(320, 680)
  await checkPicker(320)
  assert.deepEqual(writes, [
    ['update', 'sina_tencent', false],
    ['update', 'sina_tencent', true],
    ['upstream', 'sina', false],
    ['upstream', 'sina', true],
  ])
  assert.ok(initial === (await samples()), '浏览和切换不应触发样本检测')
  await multipleSources()
  await interruptedSave()
  await competingChange()
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
