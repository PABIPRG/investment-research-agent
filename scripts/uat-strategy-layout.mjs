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
  await page.getByRole('heading', { name: '策略列表' }).waitFor()

  for (const heading of ['参与验证', '影子组合', '需要你处理']) {
    assert.ok(await page.getByText(heading, { exact: true }).first().isVisible())
  }
  pass('三个概览卡按验证规模、收益和处理事项分层')

  for (const group of ['需要你处理', '正在积累影子', '已满验证门槛', '未通过或已停止']) {
    assert.ok(await page.getByText(group, { exact: true }).first().isVisible())
  }
  assert.equal(await page.getByText('系统运行与记录', { exact: true }).first().isVisible(), true)
  pass('策略按四个工作流分组，系统运行区位于策略之后')

  await page.getByRole('button', { name: /^需要你处理（/ }).click()
  await page.getByText('待回测、待确认进化动作或已有衍生候选。', { exact: true }).waitFor()
  assert.equal(await page.getByText('正在积累影子', { exact: true }).count(), 0)
  pass('状态筛选只显示所选分组')

  await page.getByRole('button', { name: /^全部（/ }).click()
  const search = page.getByLabel('搜索策略或证券')
  await search.fill('不存在的策略')
  await page.getByText('没有符合条件的策略', { exact: true }).waitFor()
  await page.getByRole('button', { name: '清除筛选', exact: true }).click()
  pass('搜索空结果可恢复')

  await page.getByRole('button', { name: '删除', exact: true }).first().click()
  await page.getByText('将从当前策略列表移除', { exact: false }).waitFor()
  await page.getByRole('button', { name: '暂不执行', exact: true }).click()
  pass('列表删除按钮进入原生确认，取消后保留策略')

  const systemDetails = page.locator('details').filter({ hasText: '系统运行与记录' }).first()
  assert.equal(await systemDetails.evaluate((element) => element.open), false)
  const system = page.getByText('系统运行与记录', { exact: true }).first()
  await system.click()
  assert.equal(await systemDetails.evaluate((element) => element.open), true)
  await page.getByText('后台验证', { exact: false }).first().waitFor()
  pass('后台运行与执行记录默认折叠、按需展开')

  await page.reload()
  await page.getByRole('button', { name: '验证与演进', exact: true }).click()
  await page.getByRole('heading', { name: '策略列表' }).waitFor()
  await page.getByText('未通过或已停止', { exact: true }).first().click()
  await page.getByText('消费电子反转', { exact: false }).first().waitFor()
  pass('刷新后策略分组和记录仍可读取')

  await page.screenshot({ path: join(out, 'strategy-layout-1440.png'), fullPage: true })
  report.screenshots.push('strategy-layout-1440.png')
  for (const width of [1024, 768, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await page.screenshot({ path: join(out, `strategy-layout-${width}.png`), fullPage: true })
    report.screenshots.push(`strategy-layout-${width}.png`)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    pass(`${width}px 无页面横向溢出`)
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
