// 本轮独立受控 DSH 实例；真实浏览器交互，合成资料，零真实通知。
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
assert.equal(runtime.model, 'controlled'); assert.equal(runtime.provider, 'synthetic')
assert.ok(runtime.instance.startsWith(out + '/instances/'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT)
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })
page.setDefaultTimeout(15000)
const report = { status: 'not-tested', model: 'controlled', data: 'synthetic', checks: [], screenshots: [] }
const errors = []; page.on('pageerror', e => errors.push(e.message))
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed: ' + name) }
const card = () => page.locator('[data-question-key] > section')
async function fold() { await page.waitForTimeout(800); for (let i = 0; i < 20; i++) { const b = page.getByRole('button', { name: '收起这条提醒，事项仍保留', exact: true }); if (!await b.isVisible()) return; await b.click() } }
async function replay() {
  await page.getByRole('button', { name: '新对话', exact: true }).click()
  await page.locator('[data-huohuo-conversation][data-arrival="true"]').waitFor()
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.fill('回放 B17：合成长文本确认验收，不创建委托。'); await editor.press('Enter')
  await card().waitFor({ timeout: 30000 })
}
async function answered() { await page.getByText(/B17 长文本验收完成/).last().waitFor({ timeout: 30000 }); await card().waitFor({ state: 'detached' }) }
async function api(path) {
  const response = await fetch(`http://127.0.0.1:${config.port}${path}`, { headers: { Authorization: `Bearer ${config.user_token}` } })
  assert.equal(response.status, 200); return response.json()
}
try {
  await page.goto(runtime.launchUrl)
  await page.locator('[data-huohuo-navigation]').waitFor({ timeout: 30000 })
  await page.locator('#huohuo-boot').waitFor({ state: 'detached' })
  const next = page.getByRole('button', { name: '继续', exact: true }); if (await next.isVisible()) await next.click()
  await fold()
  const before = (await api('/mandates')).items
  await replay()
  await card().getByRole('radio', { name: '确认执行', exact: true }).click()
  await card().getByRole('region', { name: '问题全文' }).focus()
  await page.keyboard.press('Enter'); await answered()
  pass('选中第一项后焦点留在问题正文，Enter 仍经原生动作提交，收到回答回执')
  await replay()
  const option = card().getByRole('radio', { name: '确认执行', exact: true })
  await option.click()
  for (const attrs of [{ isComposing: true }, { repeat: true }, { shiftKey: true }, { ctrlKey: true }]) {
    await option.dispatchEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...attrs })
    assert.equal(await card().isVisible(), true)
  }
  await card().getByRole('region', { name: '问题全文' }).focus()
  await page.keyboard.press('Enter'); await answered()
  pass('输入法确认、长按重复、Shift/Ctrl+Enter 不误提交；随后普通 Enter 可提交')
  await replay()
  await card().getByRole('radio', { name: '取消', exact: true }).click()
  await page.keyboard.press('Enter'); await answered()
  assert.match(await page.locator('body').innerText(), /取消/)
  pass('第二项选择后 Enter 提交当前选择，无需移动到提交按钮')
  await replay()
  await card().getByRole('region', { name: '问题全文' }).focus(); await page.keyboard.press('Enter')
  assert.equal(await card().isVisible(), true)
  await card().getByRole('radio', { name: '确认执行', exact: true }).click()
  await card().getByRole('button', { name: '收起问题卡片', exact: true }).focus()
  await page.keyboard.press('Enter')
  await card().getByRole('button', { name: '展开问题卡片', exact: true }).waitFor()
  await page.keyboard.press('Enter')
  await card().getByRole('button', { name: /提交/ }).click(); await answered()
  pass('未选答案不自动提交；收起与展开按钮保留自身 Enter 行为；鼠标提交正常')
  assert.equal((await api('/mandates')).items.length, before.length)
  const item = before.find(x => x.decisions?.some(d => d.condition_result === 'met'))
  assert.ok(item)
  const decision = item.decisions.find(d => d.condition_result === 'met')
  const url = new URL(runtime.launchUrl)
  url.hash = new URLSearchParams({ 'huohuo-view': 'mandates', mandate: item.mandate.mandate_id, decision: decision.decision_id }).toString()
  await page.goto(url.href)
  const dialog = page.getByRole('dialog', { name: /委托详情/ })
  await dialog.waitFor(); await fold()
  const row = dialog.locator(`[id="${decision.decision_id}"]`)
  await row.getByText(/报价资料已绑定/).waitFor()
  assert.equal(await row.getByText('你需要做什么', { exact: true }).count(), 0)
  assert.equal(await row.getByText('查看本次完整内容', { exact: true }).count(), 0)
  await row.getByText('执行与排查信息', { exact: true }).click()
  assert.match(await row.innerText(), /本次约定：第/)
  await row.getByText('执行与排查信息', { exact: true }).click()
  pass('从真实提醒深链进入，先展示这次研究结论，送达信息可展开，保留历史约定版本')
  for (const colorScheme of ['light', 'dark']) for (const [width, height] of [[1440, 900], [1024, 768], [768, 900], [390, 844], [390, 500]]) {
    await page.emulateMedia({ colorScheme }); await page.setViewportSize({ width, height }); await page.waitForTimeout(500)
    const metrics = await dialog.evaluate(el => {
      const footer = el.querySelector('footer'), ask = footer.querySelector('[data-ask-mandate] button')
      const edit = [...footer.querySelectorAll('button')].find(b => b.textContent.trim() === '修改约定')
      const a = ask.getBoundingClientRect(), b = edit.getBoundingClientRect()
      return { gap: b.left - a.right, sameRow: Math.abs(a.top - b.top) < 2, overflow: el.scrollWidth > el.clientWidth + 1,
        hittable: [...footer.querySelectorAll('button')].every(b => { const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) }) }
    })
    assert.equal(metrics.overflow, false); assert.equal(metrics.hittable, true)
    assert.equal(metrics.sameRow, true); assert.ok(metrics.gap >= 7 && metrics.gap <= 13, JSON.stringify(metrics))
    const name = `reminder-${width}x${height}-${colorScheme}.png`
    await page.screenshot({ path: join(out, name) }); report.screenshots.push(name)
  }
  pass('1440/1024/768/390 与低高度，浅深主题：关联按钮间距8px，管理组分开，无溢出或遮挡')
  await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ colorScheme: 'light' })
  await row.getByText('执行与排查信息', { exact: true }).click()
  assert.equal(await row.locator('details[open]').count() > 0, true)
  await page.reload(); await dialog.waitFor()
  await page.waitForFunction(id => document.activeElement?.id === id, decision.decision_id)
  pass('完整内容可展开，刷新保留提醒深链与键盘定位')
  // 只替换本轮合成响应的展示字段，不修改数据库或发送通知。
  const projection = structuredClone(item)
  const projected = projection.decisions.find(d => d.decision_id === decision.decision_id)
  delete projected.research_conclusion
  projected.detail = 'any:unmet(price=12.1 <= 11.25 -> 不满足; price=12.1 >= 13 -> 不满足)'
  projected.condition_result = 'unmet'; projected.decision = 'suppress'; projected.reason_code = 'no_material_change'
  projection.notifications = []
  const endpoint = '**/api/huohuo/mandate-history?*section=notifications*'
  await page.route(endpoint, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...projection, next_cursor: null }) }))
  await page.reload(); await dialog.waitFor(); await fold(); await page.waitForTimeout(350)
  await row.getByRole('heading', { name: '股价尚未达到提醒条件', exact: true }).waitFor()
  await row.getByText('股价 12.1 元，未达到不高于 11.25 元的条件', { exact: true }).waitFor()
  await row.getByText('股价 12.1 元，未达到不低于 13 元的条件', { exact: true }).waitFor()
  await page.screenshot({ path: join(out, 'numeric-projection-light.png') }); report.screenshots.push('numeric-projection-light.png')
  projected.detail = '程序已按合格来源完成数值条件检查；未调用模型。'
  projected.condition_result = 'met'
  // 不借用另一份研究原因掩盖本次缺失的条件明细。
  projection.results = []
  await page.reload(); await dialog.waitFor(); await fold(); await page.waitForTimeout(350)
  await row.getByText(/缺少具体条件明细/).waitFor()
  assert.doesNotMatch(await row.innerText(), /未调用模型/)
  await page.screenshot({ path: join(out, 'missing-projection-light.png') }); report.screenshots.push('missing-projection-light.png')
  projected.reason_code = 'due_reminder'; projected.condition_result = 'unknown'
  await page.reload(); await dialog.waitFor(); await fold()
  await row.getByRole('heading', { name: '已到你约定的提醒时间', exact: true }).waitFor()
  assert.doesNotMatch(await row.innerText(), /请先查看本次资料缺口/)
  await row.getByText('可查看本次提醒内容；需要调整时间或范围时，可修改约定。', { exact: false }).waitFor()
  await page.unroute(endpoint)
  pass('合成响应展示验收：历史数值逐条翻译，缺失条件明示无法核对，执行术语默认收起；数据库未修改')
  assert.deepEqual(errors, [])
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'; report.error = String(error).replace(/([?&]token=)[^&#\s]+/g, '$1[redacted]')
  await page.screenshot({ path: join(out, 'clarity-failure.png') }); throw Error(report.error)
} finally {
  await browser.close(); await writeFile(join(out, 'clarity-report.json'), JSON.stringify(report, null, 2))
}
