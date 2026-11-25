// Run against a fresh smoke-skills --serve --business --activity instance after seed-mandate-history-uat.py.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
const base = resolve(process.env.HUOHUO_SMOKE_OUT || 'artifacts/history-uat')
const runtime = JSON.parse(await readFile(join(base, 'runtime.json'), 'utf8'))
assert.equal(runtime.provider, 'synthetic')
assert.equal(runtime.model, 'controlled')
assert.equal(resolve(runtime.instance, '..'), join(base, 'instances'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT || 'playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.name))
  const url = new URL(runtime.launchUrl)
  assert.equal(url.hostname, '127.0.0.1')
  assert.ok(url.searchParams.has('token'))
  await page.goto(url.href)
  const nav = page.locator('[data-huohuo-navigation]')
  await nav.waitFor()
  await page.reload()
  await nav.waitFor()
  const intro = page.getByRole('button', { name: '继续', exact: true })
  if (await intro.isVisible()) await intro.click()
  const raw = await fetch('http://127.0.0.1:' + config.port + '/mandates', {
    headers: { Authorization: 'Bearer ' + config.user_token },
  })
  assert.equal(raw.status, 200)
  const original = await raw.text()
  assert.ok(Buffer.byteLength(original) >= 14_100_000)
  assert.ok(original.length > 8_000_000)
  const target = JSON.parse(original).items.find((i) => i.executions.length >= 1600)
  assert.ok(target)
  const requests = []
  page.on('request', (r) => {
    if (r.url().includes('/mandate-history?')) requests.push(r.url())
  })
  await page.locator('#huohuo-boot').waitFor({ state: 'detached' })
  if (await intro.isVisible()) await intro.click()
  async function dismissReminders() {
    for (let i = 0; i < 25; i++) {
      const close = page.getByRole('button', { name: '收起这条提醒，事项仍保留', exact: true })
      if (!(await close.count())) break
      await close.click()
    }
  }
  await dismissReminders()
  const [summary] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname.endsWith('/mandate-summaries')),
    nav.getByText('我的委托', { exact: true }).click(),
  ])
  assert.equal(summary.status(), 200)
  const summaryBytes = (await summary.body()).length
  const cards = page.getByRole('list', { name: '委托卡片' })
  await cards.waitFor()
  assert.ok(summaryBytes < 100_000)
  assert.equal(requests.length, 0)
  await cards
    .getByRole('listitem')
    .filter({ hasText: target.revision.goal })
    .getByRole('button', { name: '详情' })
    .click()
  const dialog = page.getByRole('dialog', { name: /委托详情/ })
  await dialog.waitFor()
  const pages = {}
  for (const [section, label, field, key] of [
    ['research', '研究记录', 'executions', 'execution_id'],
    ['evidence', '参考资料', 'evidence', 'evidence_id'],
  ]) {
    const wait = () =>
      page.waitForResponse(
        (r) =>
          r.url().includes('/mandate-history?') &&
          new URL(r.url()).searchParams.get('section') === section,
      )
    let response = wait()
    await dialog.getByRole('button', { name: new RegExp('^' + label) }).click()
    const firstResponse = await response,
      first = await firstResponse.json()
    assert.equal(firstResponse.status(), 200)
    assert.equal(first[field].length, 5)
    const ids = first[field].map((row) => row[key])
    const region = dialog.getByRole('region', {
      name: section === 'research' ? '研究记录分区' : '参考资料分区',
    })
    if (section === 'research') {
      await region.locator('[id="execution-' + ids[0] + '"]').waitFor()
      await region.getByText('查看这次研究的内容与依据', { exact: true }).first().click()
      const link = region.getByRole('link', { name: '查看本次留存依据 1' }).first()
      const saved = await page.request.get(
        new URL(await link.getAttribute('href'), page.url()).href,
      )
      assert.equal(saved.status(), 200)
      assert.ok((await saved.text()).includes('合成证据'))
    } else {
      await region.locator('section[aria-label="留存资料"] summary').first().click()
      await region.getByText(first.evidence[0].limitations[0], { exact: true }).first().waitFor()
    }
    const pager = region.getByRole('navigation', { name: '记录翻页' }).first()
    if (section === 'research') {
      await page.route(
        '**/mandate-history?*after=*',
        (route) => route.fulfill({ status: 503, body: '{}' }),
        { times: 1 },
      )
      await pager.getByRole('button', { name: '下一页' }).click()
      await region.getByRole('alert').waitFor()
      response = wait()
      await region.getByRole('button', { name: '重试这一页' }).click()
    } else {
      response = wait()
      await pager.getByRole('button', { name: '下一页' }).click()
    }
    const secondResponse = await response,
      second = await secondResponse.json()
    assert.equal(secondResponse.status(), 200)
    assert.equal(second[field].length, 5)
    assert.ok(second[field].every((row) => !ids.includes(row[key])))
    if (section === 'research')
      await region.locator('[id="execution-' + second.executions[0].execution_id + '"]').waitFor()
    else {
      await region.locator('section[aria-label="留存资料"] summary').first().click()
      await region.getByText(second.evidence[0].limitations[0], { exact: true }).first().waitFor()
    }
    response = wait()
    await pager.getByRole('button', { name: '上一页' }).click()
    assert.deepEqual(
      (await (await response).json())[field].map((row) => row[key]),
      ids,
    )
    pages[section] = [(await firstResponse.body()).length, (await secondResponse.body()).length]
  }
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await dialog.getByRole('button', { name: /^研究记录/ }).isVisible())
  const old = target.executions[1200].execution_id
  const deep = new URL(page.url())
  deep.hash = new URLSearchParams({
    'huohuo-view': 'mandates',
    mandate: target.mandate.mandate_id,
    execution: old,
  }).toString()
  await page.goto(deep.href)
  await page.reload()
  await page.waitForFunction((id) => document.activeElement?.id === 'execution-' + id, old)
  await dismissReminders()
  await dialog.getByRole('button', { name: '回到最新记录' }).click()
  await dialog.getByRole('button', { name: '下一页' }).waitFor()
  assert.equal(await dialog.locator('[id="execution-' + old + '"]').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      legacyBytes: Buffer.byteLength(original),
      summaryBytes,
      executions: target.executions.length,
      evidence: target.evidence.length,
      pages,
    }),
  )
} finally {
  await browser.close()
}
