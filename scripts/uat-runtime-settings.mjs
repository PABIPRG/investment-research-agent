// HUOHUO_SMOKE_OUT 指向本地受控 smoke-skills 实例。先 build 和 plugin:pack，
// 再运行 node scripts/uat-runtime-settings.mjs [插件产物目录]。全程只模拟运行状态接口。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT || 'artifacts/skills-smoke')
const dir = resolve(process.argv[2] || 'artifacts/dsh-plugin')
const report = JSON.parse(await readFile(join(dir, 'package-report.json'), 'utf8'))
assert.equal(report.name, '@pab-iprg/huohuo-dsh')
assert.equal(
  createHash('sha256')
    .update(await readFile(report.tarball))
    .digest('hex'),
  report.sha256,
)
const source = execFileSync('tar', ['-xOf', report.tarball, 'package/client.js'], {
  encoding: 'utf8',
  maxBuffer: 8 * 1024 * 1024,
})
const fixture = (await readFile('ui/client.js', 'utf8')).trim()
const bundled = source.replace('id:"@pab-iprg/huohuo-dsh"', 'id:"@huohuo/chat-ui"')
assert.notEqual(bundled, source)

const { browser, page, enter, errors, origin, button } = await controlBrowser(out, {
  width: 1366,
  height: 920,
})
const states = {
  ready: { status: 'ready', stage: '已就绪', scope: 'isolated' },
  failed: { status: 'failed', stage: '准备失败', retryable: true, error: '受控下载失败' },
  preparing: { status: 'preparing', stage: '正在准备受控环境' },
  stopped: { status: 'stopped', stage: '准备已取消', retryable: true },
  blocked: { status: 'failed', stage: '不允许重试', retryable: false },
  upgrade: { status: 'failed', stage: '升级未完成', retryable: true, preparationMode: 'upgrade' },
}
let phase = 'ready'
const requests = []
const retryHold = Promise.withResolvers()
const oldRead = Promise.withResolvers(),
  releaseOld = Promise.withResolvers(),
  finished = Promise.withResolvers()

async function connection(route) {
  const request = route.request()
  if (request.method() === 'POST') {
    const { action } = request.postDataJSON()
    requests.push(action)
    if (action === 'cancel') phase = 'stopped'
    else if (action !== 'retry') return route.abort()
    else if (requests.length === 1) {
      await retryHold.promise
      return route.fulfill({ status: 503, json: { detail: '受控失败' } })
    } else phase = 'preparing'
  } else if (phase === 'old') {
    oldRead.resolve()
    await releaseOld.promise
    try {
      await route.fulfill({ json: { status: 'failed', stage: '已过期的旧状态', retryable: true } })
    } finally {
      finished.resolve()
    }
    return
  }
  await route.fulfill({ json: states[phase] })
}

try {
  page.setDefaultTimeout(8000)
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  // 只替换本次浏览器拿到的受控界面模块，使用打包后的插件入口，宿主和用户的安装不变。
  await page.route(origin + '/plugins/**', async (route) => {
    if (
      new URL(route.request().url()).pathname !== '/plugins/' ||
      route.request().resourceType() !== 'script'
    )
      return route.fallback()
    const response = await route.fetch()
    const body = await response.text()
    await route.fulfill({ response, body: body.replace(fixture, () => bundled) })
  })
  await page.route(origin + '/api/huohuo-dsh/connection', connection)
  await enter()
  const overlay = page.locator('dialog[aria-labelledby="huohuo-preparation-title"][open]')
  const panel = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: '火火运行状态', exact: true }) })
    .last()
  const pick = (name) => panel.getByRole('button', { name, exact: true })
  const retry = pick('重试准备'),
    refresh = pick('刷新状态')
  await button('设置').first().click()
  await button('火火运行状态').click()
  await panel.getByText('已就绪').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  phase = 'failed'
  await refresh.click()
  await retry.click()
  await pick('正在重试…').waitFor()
  assert.ok(await refresh.isDisabled())
  retryHold.resolve()
  await panel.getByText('重试未确认，请刷新状态后核对。').waitFor()
  await retry.click()
  await panel.getByText('正在准备受控环境').waitFor()
  assert.equal(await retry.count(), 0)
  phase = 'blocked'
  await refresh.click()
  await panel.getByText('不允许重试').waitFor()
  assert.equal(await retry.count(), 0)
  console.log('passed 重试等待、失败与恢复，仅在允许时展示入口')

  phase = 'old'
  await Promise.race([
    oldRead.promise,
    page.waitForTimeout(4500).then(() => {
      throw Error('未收到后台轮询')
    }),
  ])
  phase = 'upgrade'
  await refresh.click()
  await pick('重试升级准备').waitFor()
  releaseOld.resolve()
  await finished.promise
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
  assert.ok(await pick('重试升级准备').isVisible())
  assert.equal(await page.getByText('已过期的旧状态').count(), 0)
  assert.equal(await overlay.count(), 0)
  console.log('passed 手动刷新后旧轮询返回，不会覆盖新状态或弹窗遮挡设置')

  await page.keyboard.press('Escape')
  await overlay.getByRole('button', { name: '重试升级准备' }).click()
  await overlay.getByRole('button', { name: '取消准备' }).click()
  await overlay.getByRole('heading', { name: '准备已取消' }).waitFor()
  const recover = async () => {
    phase = 'ready'
    await page.waitForEvent('load')
    await page.locator('[data-huohuo-navigation]').waitFor()
    assert.equal(await overlay.count(), 0)
  }
  await recover()
  phase = 'failed'
  await page.reload()
  await overlay.getByRole('heading', { name: '火火暂时无法启动' }).waitFor()
  assert.equal(await page.locator('[data-huohuo-navigation]').count(), 0)
  await overlay.getByRole('button', { name: '重试准备' }).click()
  await overlay.getByRole('button', { name: '取消准备' }).waitFor()
  await recover()
  assert.deepEqual(requests, ['retry', 'retry', 'retry', 'cancel', 'retry'])
  assert.deepEqual(errors, [])
  console.log('passed 离开设置后由启动弹窗接管，支持取消，首次启动失败后重试成功才加载业务界面')
} finally {
  retryHold.resolve()
  releaseOld.resolve()
  await browser.close()
}
