// Real DSH/API/SQLite, fresh smoke-skills --serve --business --activity fixture only.
import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const base = resolve(process.env.HUOHUO_SMOKE_OUT || 'artifacts/activity-summary-uat')
const runtime = JSON.parse(await readFile(join(base, 'runtime.json'), 'utf8'))
assert.equal(runtime.model, 'controlled')
assert.equal(runtime.provider, 'synthetic')
assert.ok(runtime.instance.startsWith(base + '/instances/'))
const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
assert.ok(config.database.startsWith(runtime.instance + '/'))
const out = join(base, 'verification'), mode = join(runtime.instance, 'activity-mode.json')
await mkdir(out, { recursive: true })
await writeFile(mode, JSON.stringify({ mode: 'normal' }))
// Grow only this explicitly synthetic database. No provider, worker or delivery.
await promisify(execFile)(config.python, ['-c', `
import json,sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
 db.row_factory=sqlite3.Row
 row=db.execute("SELECT e.id,x.job_id,x.mandate_id FROM executions e JOIN execution_jobs x ON x.execution_id=e.id WHERE e.status='succeeded' ORDER BY e.created_at DESC LIMIT 1").fetchone()
 assert row is not None
 templates={table:dict(db.execute('SELECT * FROM '+table+' WHERE '+key+'=?',(value,)).fetchone()) for table,key,value in [('research_jobs','job_id',row['job_id']),('executions','id',row['id']),('execution_jobs','execution_id',row['id'])]}
 if not db.execute("SELECT count(*) FROM executions WHERE id LIKE 'EXE_size_%'").fetchone()[0]:
  for i in range(1432):
   eid,jid=f'EXE_size_{i:04}',f'JOB_size_{i:04}'
   stamp=templates['executions']['created_at']-i-1
   result=json.dumps({'summary':'【合成大历史】'+'x'*6000,'evidence_ids':[],'judgements':{'claim':{'judgement':'unknown'}}})
   overrides={'research_jobs':{'job_id':jid,'dedupe_key':jid},'executions':{'id':eid,'request_key':eid,'current_attempt':None,'created_at':stamp,'updated_at':stamp,'result':result},'execution_jobs':{'execution_id':eid,'job_id':jid}}
   for table,template in templates.items():
    value=template|overrides[table]
    db.execute('INSERT INTO '+table+' ('+','.join(value)+') VALUES ('+','.join('?' for _ in value)+')',tuple(value.values()))
 print(json.dumps({'synthetic_extra_executions':1432}))
`, config.database])
const { chromium } = await import(process.env.HUOHUO_PLAYWRIGHT || 'playwright')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
const page = await context.newPage(), errors = [], requests = [], responses = []
const report = { status: 'not-tested', environment: '真实 DSH/SQLite；独立合成大历史，无真实模型与外发', checks: [] }
page.setDefaultTimeout(20000)
page.on('pageerror', error => errors.push(error.message))
page.on('request', request => { if (request.url().includes('/api/huohuo/')) requests.push(new URL(request.url()).pathname) })
page.on('response', async response => {
  const url = new URL(response.url())
  if (url.pathname === '/api/huohuo/mandate-history' && url.searchParams.get('section') === 'activity' && response.ok()) {
    try {
      const raw = await response.text(), data = JSON.parse(raw)
      responses.push({ id: url.searchParams.get('id'), after: url.searchParams.get('after'), bytes: Buffer.byteLength(raw), rows: data.executions.length })
    } catch {}
  }
})
const pass = name => { report.checks.push({ name, status: 'passed' }); console.log('passed: ' + name) }
async function eventually(predicate) {
  for (let i = 0; i < 80; i++) { if (await predicate()) return; await page.waitForTimeout(200) }
  throw Error('等待状态更新超时')
}
async function fold() {
  for (let i = 0; i < 20; i++) {
    const close = page.getByRole('button', { name: '收起这条提醒，事项仍保留', exact: true })
    if (!await close.count()) return
    await close.click()
  }
}
const nav = page.getByRole('navigation', { name: '动态视图', exact: true })
try {
  await page.goto(runtime.launchUrl)
  await page.locator('[data-huohuo-navigation]').waitFor()
  await page.locator('#huohuo-boot').waitFor({ state: 'detached' })
  const intro = page.getByRole('button', { name: '继续', exact: true })
  if (await intro.isVisible()) await intro.click()
  await fold()
  pass('从当前进程完整认证入口进入真实产品首页')
  const legacy = await context.request.get(new URL('/api/huohuo/mandates', runtime.launchUrl).href)
  assert.equal(legacy.status(), 502)
  assert.equal((await legacy.json()).error, 'response_too_large')
  pass('1432 条新增合成历史使旧完整列表稳定复现响应超限502')
  await page.getByRole('button', { name: /^动态/ }).click()
  await nav.waitFor()
  await page.getByRole('button', { name: '加载更早的研究记录', exact: true }).waitFor()
  await page.getByRole('button', { name: '查看结果与依据', exact: true }).first().waitFor()
  assert.equal(await page.getByRole('region', { name: '委托研究结果读取提示' }).count(), 0)
  assert.equal(await page.getByText('还有部分委托没能加载出来，下面先显示已加载的记录。', { exact: true }).count(), 0)
  assert.ok(requests.includes('/api/huohuo/mandate-summaries'))
  assert.ok(!requests.includes('/api/huohuo/mandates'))
  await page.getByRole('heading', { name: '正在跟进', exact: true }).waitFor()
  assert.ok(responses.every(r => r.rows <= 5 && r.bytes < 30000))
  pass('动态真实加载成功，跟进和研究结果可见；仅摘要与每批五条轻量读取')
  await writeFile(mode, JSON.stringify({ mode: 'history-error' }))
  await page.getByRole('button', { name: '加载更早的研究记录', exact: true }).click()
  const moreError = page.getByRole('region', { name: '更早的研究记录读取提示', exact: true })
  await moreError.waitFor()
  assert.ok(await page.getByRole('button', { name: '查看结果与依据', exact: true }).count())
  await writeFile(mode, JSON.stringify({ mode: 'normal' }))
  await moreError.getByRole('button', { name: '再试一次', exact: true }).click()
  await moreError.waitFor({ state: 'detached' })
  await eventually(() => responses.some(r => r.after))
  pass('读取更早记录失败时保留当前内容；重试通过既有游标继续读取')
  await writeFile(mode, JSON.stringify({ mode: 'mandates-error' }))
  await page.getByRole('button', { name: '刷新动态', exact: true }).click()
  await page.getByRole('region', { name: '委托研究结果读取提示', exact: true }).waitFor()
  assert.ok(await page.getByRole('button', { name: '查看结果与依据', exact: true }).count())
  await writeFile(mode, JSON.stringify({ mode: 'normal' }))
  await page.getByRole('button', { name: '刷新动态', exact: true }).click()
  await page.getByRole('region', { name: '委托研究结果读取提示', exact: true }).waitFor({ state: 'detached' })
  pass('刷新失败保留旧快照，恢复后成功读取最新一批')
  await page.getByRole('button', { name: '查看结果与依据', exact: true }).first().click()
  const dialog = page.getByRole('dialog', { name: /委托详情/ })
  await dialog.waitFor()
  await eventually(async () => await dialog.locator('[id^="execution-"]').count() > 0)
  pass('动态卡片通过原入口返回对应委托的研究历史与依据')
  await dialog.getByRole('button', { name: /^关闭/ }).click()
  await page.getByRole('button', { name: /^动态/ }).click()
  await nav.getByRole('button', { name: '历史记录', exact: true }).click()
  await page.reload()
  await page.locator('[data-huohuo-navigation]').waitFor()
  await fold()
  await page.getByRole('button', { name: /^动态/ }).click()
  await nav.waitFor()
  assert.equal(await nav.getByRole('button', { name: '历史记录', exact: true }).getAttribute('aria-pressed'), 'true')
  await nav.getByRole('button', { name: '最新变化', exact: true }).click()
  await page.getByRole('button', { name: '加载更早的研究记录', exact: true }).waitFor()
  pass('刷新后重新进入动态仍保留历史视图，切回最新后仍可继续读取大历史')
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 })
    await fold()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.screenshot({ path: join(out, `activity-${width}.png`), fullPage: true })
  }
  pass('桌面和390窄屏无横向溢出，研究摘要和继续读取入口可见')
  assert.deepEqual(errors, [])
  report.status = 'passed'
  report.activityResponses = responses
  report.maxPageBytes = Math.max(...responses.map(r => r.bytes))
} catch (error) {
  report.status = 'failed'; report.error = String(error)
  await page.screenshot({ path: join(out, 'failure.png'), fullPage: true }).catch(() => {})
  throw error
} finally {
  await writeFile(mode, JSON.stringify({ mode: 'normal' }))
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2))
  await browser.close()
}
