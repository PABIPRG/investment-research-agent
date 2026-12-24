// Start smoke-skills.mjs --serve --entity-confirmation with a fresh HUOHUO_SMOKE_OUT.
// Run this script, restart the same fixture with HUOHUO_SMOKE_REUSE=1, then run with --restart.
import assert from 'node:assert/strict'
import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { controlBrowser, visibleArea } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/session-rename-uat')
const runtimeFile = join(out, 'runtime.json')
const runtime = JSON.parse(await readFile(runtimeFile, 'utf8'))
const restart = process.argv.includes('--restart') || process.env.HUOHUO_SMOKE_REUSE === '1'
const baseline = join(out, 'rename-report.json')
const report = {
  status: 'not-tested',
  instance: basename(runtime.instance),
  checks: [],
  sessions: [],
}
assert.ok(
  runtime.source_linked && runtime.model === 'controlled' && runtime.provider === 'synthetic',
)
assert.match(report.instance, /^skills-[\w-]+$/)
const base = resolve(process.env.HUOHUO_SMOKE_TMP ?? join(out, 'instances'))
assert.equal(runtime.instance, join(base, report.instance), '只允许本次指定目录内的受控实例')
const fixture = await readFile(
  join(runtime.instance, 'dsh/profiles/huohuo-chat/cordis.patch.yml'),
  'utf8',
)
assert.match(fixture, /entity-confirmation-model\.js/, '只允许独立实体回放夹具')
if (restart) {
  const before = JSON.parse(await readFile(baseline, 'utf8'))
  assert.equal(before.status, 'passed')
  assert.equal(before.instance, report.instance)
  const stopped = (await stat(join(out, 'runtime-stopped.json'))).mtimeMs
  assert.ok(
    (await stat(baseline)).mtimeMs < stopped && stopped < (await stat(runtimeFile)).mtimeMs,
    '请先重启原受控实例',
  )
  report.sessions = before.sessions
}
const pass = (name) => {
  console.log('passed', name)
  report.checks.push({ name, status: 'passed' })
}
const desktop = { width: 1380, height: 900 }
const phone = { width: 320, height: 568 }
const { browser, page, button, enter, errors, origin } = await controlBrowser(out, desktop, {
  mobile: restart,
})
const recent = page.getByRole('list', { name: '最近对话' })
const history = page.getByRole('dialog', { name: '历史对话', exact: true })
const dialog = page.getByRole('dialog', { name: '重命名对话', exact: true })
const field = dialog.getByRole('textbox', { name: '对话标题' })
const save = dialog.getByRole('button', { name: '保存', exact: true })
const conversation = page.locator('[data-huohuo-conversation]')
const editor = conversation.locator('[data-composer-input]:visible').first()
const session = () => conversation.getAttribute('data-huohuo-session')
const heading = (name) => conversation.getByRole('heading', { name, exact: true })
const rename = (root, name) =>
  root.getByRole('button', { name: `重命名对话“${name}”`, exact: true })
const focused = (el) => el.evaluate((node) => node === document.activeElement)
const home = () => page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
const screenshot = (name) => page.screenshot({ path: join(out, 'rename-' + name + '.png') })
const generated = '实体确认受控回放'
const first = '财报 核对'
const inactive = '半年报与经营现金流'
const older = '半年报与经营现金流 · 已核对'
const long = '第二份' + 'A'.repeat(71) // The pinned DSH preset accepts 80 UTF-8 bytes.
async function sendFixture(turn) {
  await editor.fill('实体回放 未知')
  await editor.press('Enter')
  await conversation
    .getByText(/受控验收：本轮未确认对象/)
    .nth(turn - 1)
    .waitFor()
  await conversation.getByText('正在处理', { exact: true }).waitFor({ state: 'hidden' })
}
async function reachable(target) {
  assert.equal(
    await target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const v = visualViewport
      return (
        r.top >= v.offsetTop - 1 &&
        r.bottom <= v.offsetTop + v.height + 1 &&
        r.left >= v.offsetLeft - 1 &&
        r.right <= v.offsetLeft + v.width + 1 &&
        el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      )
    }),
    true,
  )
}

// Drop only this tab's rename request. Leave the DSH stream and other RPCs intact.
async function interruptSave() {
  const pending = Promise.withResolvers()
  const match = (url) => url.origin === origin && url.pathname.endsWith('/rename')
  let attempts = 0
  await page.route(match, async (route) => {
    attempts++
    await pending.promise
    await route.abort('connectionreset')
  })
  try {
    await save.click()
    await button('正在保存…').waitFor()
    assert.ok(await button('取消').isDisabled())
    await field.press('Escape')
    await button('关闭重命名对话').click()
    assert.equal(await field.inputValue(), inactive)
    pending.resolve()
    await dialog.getByRole('alert').filter({ hasText: '无法确认' }).waitFor()
    assert.equal(attempts, 1)
    assert.ok(await focused(field))
    await page.setViewportSize(phone)
    await reachable(field)
    assert.equal(await field.inputValue(), inactive)
    await page.setViewportSize(desktop)
    pass('保存中防止重复提交和意外关闭，连接中断后保留草稿，切换布局可手动重试')
  } finally {
    pending.resolve()
    await page.unroute(match)
  }
}

async function exercise() {
  assert.equal(await recent.getByRole('listitem').count(), 0, '请使用全新的受控实例')
  await sendFixture(1)
  const a = await session()
  await heading(generated).waitFor()
  const active = rename(recent, generated)
  await recent.locator('button[aria-current=page]').focus()
  await page.keyboard.press('Tab')
  assert.ok(await focused(active))
  await page.keyboard.press('Enter')
  await field.waitFor()
  assert.ok(await focused(field))
  assert.equal(await field.inputValue(), generated)
  assert.ok(
    await field.evaluate((e) => e.selectionStart === 0 && e.selectionEnd === e.value.length),
  )
  await field.fill('取消编辑')
  await field.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await focused(active))
  await active.click()
  assert.equal(await field.inputValue(), generated)
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  await active.click()
  await field.fill('   ')
  assert.ok(await save.isDisabled())
  await field.fill('输入法确认不提交')
  await field.press('Shift+Enter')
  await field.press('Control+Enter')
  await field.dispatchEvent('compositionstart')
  await field.press('Enter')
  await field.dispatchEvent('compositionend')
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await field.inputValue(), '输入法确认不提交')
  pass('最近列表键盘进入、全选、取消和焦点恢复，空白与组合键不提交')
  await field.fill('\u200b')
  await field.press('Enter')
  await dialog.getByRole('alert').filter({ hasText: '可见文字' }).waitFor()
  assert.equal(await field.inputValue(), '\u200b')
  assert.ok(await focused(field))
  await screenshot('invalid')
  await field.fill('  财报   核对  ')
  await field.press('Enter')
  await heading(first).waitFor()
  await rename(recent, first).waitFor()
  assert.equal(await session(), a)
  await sendFixture(2)
  await heading(first).waitFor()
  pass('DSH 拒绝不可见字符后保留输入，重试显示宿主规范化标题，继续提问保留手动标题')

  await button('新对话').click()
  await home()
  await sendFixture(1)
  await heading(generated).waitFor()
  const b = await session()
  assert.ok(a && b && a !== b)
  const draft = '保持当前草稿'
  await editor.fill(draft)
  await rename(recent, first).click()
  await field.fill(inactive)
  await interruptSave()
  await save.click()
  await rename(recent, inactive).waitFor()
  await heading(generated).waitFor()
  assert.equal(await session(), b)
  assert.equal(await editor.innerText(), draft)
  await screenshot('recent')
  pass('最近列表修改非当前会话，当前内容和草稿保持')

  await page.setViewportSize(phone)
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.waitForFunction(() => document.body.hasAttribute('data-ds-dark-theme'))
  await button('历史对话').click()
  await rename(history, inactive).click()
  await field.fill('放弃')
  await button('取消').click()
  await history.waitFor()
  assert.ok(await focused(rename(history, inactive)))
  await rename(history, inactive).click()
  await field.press('Escape')
  await history.waitFor()
  await rename(history, inactive).click()
  assert.equal(await field.inputValue(), inactive)
  await field.fill(older)
  await save.click()
  await rename(history, older).waitFor()
  assert.equal(await session(), b)
  pass('历史列表取消后保留原值，修改非当前会话不切换')
  await rename(history, generated).click()
  await field.fill(long + '超出部分')
  await visibleArea(page, 265, { top: 30, keyboard: true })
  await reachable(field)
  await reachable(save)
  await screenshot('phone-edit')
  await save.click()
  await visibleArea(page)
  await rename(history, long).waitFor()
  assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot('phone-history')
  await button('关闭历史对话').click()
  await heading(long).waitFor()
  assert.equal(await session(), b)
  assert.equal(await editor.innerText(), draft)
  pass('320px 深色历史列表逐层取消，模拟键盘下保存当前会话，长标题以 DSH 接受值回显')
  await page.setViewportSize(desktop)
  await button('设置').click()
  await button('中文').click()
  await page.getByText('English', { exact: true }).click()
  await button('Close').click()
  await button(`Rename chat “${older}”`).click()
  assert.equal(await page.getByRole('textbox', { name: 'Chat title' }).inputValue(), older)
  await button('Cancel').click()
  await button('Settings').click()
  await button('English').click()
  await page.getByText('中文', { exact: true }).click()
  await button('关闭').click()
  pass('切换中英文后改名入口和编辑框同步翻译，用户标题保留')
  report.sessions = [
    { id: a, title: older, turns: 2 },
    { id: b, title: long, turns: 1 },
  ]
}

// Read only this synthetic instance's durable log, including the user/provider provenance.
async function verifyLog() {
  const root = join(runtime.instance, 'dsh/sessions')
  const files = (await readdir(root, { recursive: true })).filter((f) =>
    /^session\.v4\.jsonl(\.zstd)?$/.test(basename(f)),
  )
  const sessions = new Map()
  for (const file of files) {
    const bytes = await readFile(join(root, file))
    const lines = (file.endsWith('.zstd') ? zstdDecompressSync(bytes) : bytes)
      .toString()
      .trim()
      .split('\n')
    const [header, ...events] = lines.map((line) => JSON.parse(line))
    sessions.set(header.id, events)
  }
  for (const { id, title, turns } of report.sessions) {
    const events = sessions.get(id)
    assert.ok(events)
    const titles = events.filter((e) => e.type === 'session/title')
    assert.equal(titles.at(-1).data.source.kind, 'user')
    assert.equal(titles.at(-1).data.title, title)
    const fromUser = events.filter(
      (e) => e.type === 'user/message' && e.data.source.kind === 'user',
    )
    const completed = events.filter(
      (e) => e.type === 'turn/end' && e.data.reason.kind === 'completed',
    )
    assert.equal(fromUser.length, turns)
    assert.equal(completed.length, turns)
    const pinned = titles.findIndex((e) => e.data.source.kind === 'user')
    assert.ok(pinned > 0 && titles[pinned - 1].data.source.kind === 'provider')
    assert.ok(titles.slice(pinned).every((e) => e.data.source.kind === 'user'))
    assert.deepEqual(
      titles.slice(pinned).map((e) => e.data.title),
      title === older ? [generated, first, inactive, older] : [long],
    )
  }
  pass('两份 DSH 日志的来源、同名固定、写入次数、用户消息数和完成轮数一致')
}

try {
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  )
  await enter()
  await home()
  pass('当前进程认证首进、去除凭据、首页与刷新')
  if (!restart) {
    await exercise()
    await page.reload()
    await home()
  }
  assert.equal(report.sessions.length, 2)
  for (const { id, title } of report.sessions) {
    await rename(recent, title).waitFor()
    await recent.getByText(title, { exact: true }).click()
    await heading(title).waitFor()
    assert.equal(await session(), id)
  }
  await page.setViewportSize(phone)
  await button('历史对话').click()
  for (const { title } of report.sessions) await rename(history, title).waitFor()
  await screenshot(restart ? 'restarted' : 'refreshed')
  pass((restart ? '重启' : '刷新') + '后两列表及原会话 ID、标题保持')
  if (restart) {
    await rename(history, older).tap()
    assert.equal(await field.inputValue(), older)
    await field.fill('放弃触屏修改')
    await button('取消').tap()
    await rename(history, older).waitFor()
    await button('关闭历史对话').tap()
    await heading(long).waitFor()
    pass('重启后 320px 触屏模拟进入编辑和取消，保留当前会话')
  }
  await verifyLog()
  assert.equal(errors.length, 0, '页面有未处理的异常')
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  if (page.url().startsWith(origin) && !new URL(page.url()).searchParams.has('token'))
    await screenshot('failure').catch(() => {})
  throw error
} finally {
  await browser.close()
  await writeFile(
    restart ? join(out, 'rename-restart-report.json') : baseline,
    JSON.stringify(report, null, 2),
  )
}
