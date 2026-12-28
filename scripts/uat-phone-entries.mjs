// Run with a fresh synthetic smoke-skills --serve --strategy, --business --activity
// --evidence or --deliverables. Only the deliverables mode generates files, in its own fixture.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { controlBrowser, visibleArea } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/skills-smoke')
const ipad = process.argv.includes('--ipad')
const small = { width: 320, height: 568 }
const { browser, page, button, enter, errors } = await controlBrowser(
  out,
  ipad ? { width: 820, height: 1180 } : { width: 390, height: 729 },
  { mobile: true, useWebKit: ipad },
)
const dialog = page.locator('dialog[open]').last()
const scope = (root, name) => root.getByRole('button', { name, exact: true })
const visit = async (name) => {
  await button('打开菜单').tap()
  const menu = page.locator('dialog[data-huohuo-menu][open]')
  await menu.locator('nav button[title="' + name + '"]').tap()
  await menu.waitFor({ state: 'hidden' })
}
const close = async () => {
  const open = page.locator('dialog[open]')
  const depth = await open.count()
  await dialog.locator(':scope > header > button').tap()
  assert.equal(await open.count(), depth - 1)
}
const check = async (el, title) => {
  await el.waitFor()
  const result = await el.evaluate((e) => {
    const r = e.getBoundingClientRect(),
      v = visualViewport
    const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    if (
      r.x < v.offsetLeft - 1 ||
      r.right > v.offsetLeft + v.width + 1 ||
      r.y < v.offsetTop - 1 ||
      r.bottom > v.offsetTop + v.height + 1
    )
      return '超出可视范围'
    return e.contains(target) ? '可触摸' : '被其他控件遮挡'
  })
  assert.equal(result, '可触摸', title + ' ' + result)
}
const settle = () =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
const fit = async (root, title) =>
  assert.ok(await root.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), title + ' 有横向溢出')
const touchSize = async (control, title) =>
  assert.ok(
    await control.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.height >= 36 && r.width >= 36
    }),
    title + ' 触摸区域过小',
  )

const keyboard = (height, top) => visibleArea(page, height, { top, keyboard: true })

async function picker() {
  await visit('持仓与自选')
  await touchSize(button('隐藏金额').or(button('显示金额')), '持仓金额')
  await button('添加持仓').first().tap()
  await touchSize(dialog.locator('summary').first(), '手动添加证券')
  const field = dialog.locator('button[aria-haspopup=dialog]').first()
  await field.scrollIntoViewIfNeeded()
  await field.tap()
  const cal = dialog.getByRole('dialog', { name: '选择日期与时间' })
  const done = scope(cal, '确定')
  await check(cal, '持仓日历')
  await check(done, '持仓日期确认')
  await touchSize(scope(cal, '上一月'), '日历翻月')
  await scope(cal, '上一月').tap()
  await scope(cal, '下一月').tap()
  await page.setViewportSize({ width: 740, height: 339 })
  await settle()
  await check(cal, '横屏日历')
  await check(done, '横屏日期确认')
  await cal.getByRole('button', { name: /调整时分/ }).tap()
  await check(done, '横屏时间确认')
  for (const target of await cal.locator('[aria-selected=true]').all())
    await check(target, '当前日期的时分')
  await scope(cal, '‹ 返回日历').tap()
  await done.tap()
  await cal.waitFor({ state: 'hidden' })
  await page.setViewportSize(small)
  await close()
  console.log('持仓日期、横屏时分、返回与确认通过')
  await page.getByRole('tab', { name: '为我关注' }).tap()
  await page.locator('summary').filter({ hasText: '研究陪伴偏好' }).tap()
  const notes = page.getByRole('textbox', { name: '偏好说明' })
  await notes.tap()
  await keyboard(265, 70)
  await check(notes, '研究陪伴偏好')
  await keyboard()
  await notes.blur()
}

async function settings() {
  await button('打开菜单').tap()
  await page.locator('dialog[data-huohuo-menu][open] button[aria-haspopup=dialog]').tap()
  const panel = page.locator('.VOzbGW_panel')
  const nav = panel.locator('.VOzbGW_navList')
  const body = panel.locator('.VOzbGW_options')
  for (const name of ['通用设置', '工具与 Skill', '资料源', '旧数据导入', '访问与登录', '模型']) {
    const option = nav.getByText(name, { exact: true })
    await check(option, name)
    await fit(option, name)
    await option.tap()
    await settle()
    await fit(body, name + ' 内容')
    assert.equal(await body.evaluate((el) => el.scrollTop), 0, name + ' 从开头显示')
    if (name === '工具与 Skill') {
      const search = panel.locator('input[type=search]')
      await check(search, '切换分区后无需先向上翻找搜索框')
      await search.tap()
      await keyboard(265, 70)
      await check(search, '目录搜索框')
      await check(option, '键盘弹出后的当前设置栏目')
      assert.ok(
        await option.evaluate(
          (e) =>
            e.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right + 1,
        ),
      )
      await keyboard()
      await search.blur()
    }
    await body.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
  }
  await scope(panel, '关闭').tap()
  await panel.waitFor({ state: 'hidden' })
  console.log('设置六个分区在窄屏下可以读全和切换')
}

async function reminders() {
  await visit('提醒方式')
  for (const name of [
    '应用内', '浏览器推送', '邮件', 'Server 酱', 'Bark', 'WxPusher', 'PushPlus', 'Pushover',
    '企业微信', '飞书', 'Telegram Bot', '钉钉', '通用 Webhook', 'ntfy', 'Gotify',
  ]) {
    await button('配置' + name).tap()
    await dialog.waitFor()
    await fit(dialog.locator('[data-detail-body]'), name)
    await check(scope(dialog, name === '浏览器推送' ? '完成' : '取消'), name + ' 返回')
    await close()
  }
  await button('设置').tap()
  await dialog.getByRole('switch').tap()
  const inputs = dialog.locator('button[aria-haspopup=dialog]')
  assert.equal(await inputs.count(), 2)
  for (const input of await inputs.all()) {
    await input.tap()
    const time = dialog.getByRole('dialog', { name: '选择时间' })
    await check(time, '静默时间')
    await check(scope(time, '确定'), '时间确认')
    for (const target of await time.locator('[aria-selected=true]').all())
      await check(target, '静默时段已选值')
    await scope(time, '确定').tap()
    await time.waitFor({ state: 'hidden' })
  }
  await scope(dialog, '取消').tap()
  console.log('五种提醒设置和静默时段的两个时间选择器通过')
}

async function strategies() {
  await visit('验证与演进')
  const rows = page.locator('section[aria-label="我的策略"] tbody tr')
  await rows.first().waitFor()
  const list = await rows.all()
  assert.ok(list.length >= 9, '需要带合成策略的验收实例')
  for (const row of list) {
    const title = row.locator('td:first-child button').first()
    const name = await title.innerText()
    await title.tap()
    assert.equal(await dialog.getAttribute('aria-label'), name)
    const evolution = dialog.locator('[data-route-disclosure]')
    assert.ok(await evolution.evaluate((el) => el.open), name + '应默认展示策略状态')
    assert.equal(await evolution.locator('[data-route-node]:visible').count(), 3)
    assert.equal(await evolution.locator('[data-route-node][aria-current]').count(), 1)
    await evolution.locator('summary').tap()
    assert.equal(await evolution.locator('[data-strategy-route]').isVisible(), false)
    for (const tab of ['概览', '交易记录', '进化记录', '策略规则']) {
      const action = scope(dialog, tab)
      await action.tap()
      assert.equal(await action.getAttribute('aria-pressed'), 'true')
      for (const summary of await dialog.locator('[data-detail-content] summary:visible').all()) {
        if (await summary.evaluate((s) => s.parentElement.open)) continue
        await summary.tap()
        assert.ok(await summary.evaluate((s) => s.parentElement.open))
      }
      await fit(dialog.locator('[data-detail-body]'), name + tab)
      await check(scope(dialog, '返回策略列表'), name + tab + '底部返回')
      if (tab === '概览') assert.ok(await evolution.locator('[data-strategy-route]').isVisible())
    }
    await scope(dialog, '更多操作').tap()
    await check(dialog.locator('[data-menu-panel]'), name + ' 详情操作菜单')
    await page.keyboard.press('Escape')
    await scope(dialog, '返回策略列表').tap()
    await dialog.waitFor({ state: 'hidden' })
    await row.locator('summary').first().tap()
    await scope(row, '查看详情').tap()
    assert.equal(await dialog.getAttribute('aria-label'), name)
    await close()
  }
  console.log(list.length + ' 条策略的进化路线、详情分区、折叠项和列表菜单通过')
}

async function failedPreview() {
  await button('新增策略').tap()
  const preview = button('预览策略')
  assert.ok(await preview.isDisabled())
  await dialog.getByText('请先选择证券。').waitFor()
  const pool = dialog.getByLabel(/启用动态资产池/)
  await pool.tap()
  await dialog.getByText('动态资产池至少需要 2 只股票。').waitFor()
  await pool.tap()
  await dialog.getByLabel('策略名称').fill('手机表单失败回访')
  await dialog.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
  await dialog.getByRole('option').filter({ hasText: '贵州茅台' }).tap()
  const notes = dialog.getByLabel('研究假设')
  await notes.fill('预览失败后仍能编辑')
  const path = '**/api/huohuo/strategy-command*'
  const fail = (route) => route.fulfill({ status: 503, json: { detail: '受控预览失败' } })
  await page.route(path, fail, { times: 1 })
  await dialog.locator('[data-detail-body]').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await button('预览策略').tap()
  const notice = dialog.getByRole('alert').filter({ hasText: '受控预览失败' })
  await check(notice, '策略预览失败反馈')
  assert.equal(await notes.inputValue(), '预览失败后仍能编辑')
  await button('预览策略').tap()
  await button('暂不执行').tap()
  await dialog.waitFor({ state: 'hidden' })
  console.log('长表单预览失败后提示可见，草稿保留，重新预览并取消通过')
}

async function attachments() {
  const add = button('添加引用或资料')
  const editor = page.locator('[contenteditable=true]:visible').first()
  const image = { name: '附件验收.png', mimeType: 'image/png', buffer: await add.screenshot() }
  const draft = '帮我分析这张截图'
  await editor.fill(draft)
  const files = page.getByRole('menuitem', { name: /添加资料/ })
  const choose = async (selection) => {
    await add.tap()
    await check(files, '添加资料')
    // Tapping the actual menu item catches WebKit dismissing it before click.
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), files.tap()])
    await files.waitFor({ state: 'hidden' })
    await chooser.setFiles(selection)
  }
  await choose([])
  assert.equal(await editor.textContent(), draft)
  await choose(image)
  const thumbnail = page.getByRole('img', { name: image.name, exact: true })
  await check(thumbnail, '待发送图片')
  await thumbnail.evaluate((img) => img.decode())
  await button('移除图片 ' + image.name).tap()
  await thumbnail.waitFor({ state: 'detached' })
  assert.equal(await editor.textContent(), draft)
  await editor.fill('')
  console.log('添加资料可取消后重选图片，缩略图可加载、移除，草稿保留')
}

async function mandates() {
  await button('添加引用或资料').tap()
  await page.getByRole('menuitem', { name: /引用委托/ }).tap()
  const picker = page.getByRole('dialog', { name: '引用委托' })
  const search = picker.getByRole('combobox')
  const option = picker.getByRole('option').last()
  await option.waitFor()
  await keyboard(302, 95)
  await check(search, '竖屏搜索委托')
  await page.setViewportSize({ width: 844, height: 390 })
  await keyboard(158, 88)
  await option.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  await settle()
  await check(option, '横屏选择最后一条委托')
  await check(search, '横屏搜索委托')
  await search.fill('受控验收无匹配项')
  const clear = scope(picker, '清除搜索，查看全部委托')
  await check(clear, '清空未命中的委托查询')
  await clear.tap()
  await option.waitFor()
  await scope(picker, '返回添加菜单').tap()
  await page.keyboard.press('Escape')
  await keyboard()
  await page.setViewportSize(small)
  console.log('引用委托的末项、无匹配、清除检索和返回菜单通过')
  await visit('我的委托')
  const badge = page.locator('[data-huohuo-reminder=collapsed]')
  await page.locator('[data-huohuo-reminder]').waitFor()
  assert.ok(!(await button('收起这条提醒，事项仍保留').isVisible()), '手机进入委托时提醒默认收起')
  await badge.waitFor()
  const cards = page.getByRole('list', { name: '委托列表' })
  const last = cards.getByRole('button', { name: /详情$/ }).last()
  await last.scrollIntoViewIfNeeded()
  await settle()
  await check(last, '列表最后的委托详情')
  await last.tap()
  const body = dialog.locator('[data-detail-body]')
  await fit(body, '委托详情')
  await touchSize(dialog.getByRole('link', { name: '管理提醒方式' }), '委托提醒方式')
  const trigger = scope(dialog, '什么时候会继续跟进')
  await trigger.tap()
  const tip = dialog.getByRole('tooltip')
  await tip.waitFor()
  assert.ok(
    await tip.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth
    }),
  )
  await trigger.tap()
  await tip.waitFor({ state: 'hidden', timeout: 1500 })
  await scope(dialog, '修改约定').tap()
  const input = dialog.locator('textarea').first()
  await input.tap()
  await keyboard(273, 185)
  await check(input, '编辑委托时的研究目标')
  await check(scope(dialog, '取消修改'), '编辑委托时的取消')
  await keyboard()
  await scope(dialog, '取消修改').tap()
  await dialog.getByRole('button', { name: /^参考资料/ }).tap()
  const sources = dialog.locator('summary').filter({ hasText: '资料检查记录' })
  await sources.tap()
  await sources.locator('..').getByText('还没有资料检查记录。').waitFor()
  await close()
  await check(badge, '返回后恢复提醒')
  await badge.tap()
  await button('收起这条提醒，事项仍保留').tap()
  await button('一次性研究').tap()
  const table = page.locator('table:visible').first()
  await table.waitFor()
  await fit(table.locator('..'), '一次性研究列表')
  const record = scope(table, '详情').last()
  await record.scrollIntoViewIfNeeded()
  await record.tap()
  await dialog.locator('[data-detail-body]').waitFor()
  await close()
  await settle()
  await check(record, '一次性研究返回原记录')
  assert.ok(await record.evaluate((e) => e === document.activeElement))
  console.log('提醒、最后的委托、提示、键盘、一次性研究列表与返回原记录通过')
}

async function conversation() {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/huohuo/app-notifications*', (route) =>
    route.fulfill({
      json: {
        scope: 'a'.repeat(32),
        items: [
          {
            id: 'phone-layout',
            kind: 'test',
            persistent: true,
            created_at: Date.now() / 1000,
            title: '合成提醒',
            body: '检查地址栏变化后的输入区。',
          },
        ],
      },
    }),
  )
  await page.reload()
  const editor = page.locator('[data-composer-input]:visible').first()
  await page.locator('[data-huohuo-entry=ready][data-arrival=true]').waitFor()
  const reminder = page.locator('aside[data-huohuo-reminder]')
  const badge = page.locator('header button[data-huohuo-reminder]')
  for (const height of [690, 635, 720, 535]) {
    await visibleArea(page, height, { event: 'visual' })
    await check(height > 660 ? reminder : badge, '地址栏变化后的提醒')
    await check(editor, '有提醒时的输入框')
  }
  await visibleArea(page)
  await button('收起这条提醒，事项仍保留').tap()
  await editor.fill('出处回放：请比较市场概况和海外市场波动，明确合成。')
  await button('发送消息').tap()
  await page
    .locator('[data-chat-flow-kind=turn-tail] [data-huohuo-evidence]')
    .waitFor({ timeout: 60000 })
  const draft = '横屏输入草稿不会自动发送。'
  await editor.fill(draft)
  const card = page.locator('[data-composer-card]:visible').first()
  await page.setViewportSize({ width: 844, height: 390 })
  await visibleArea(page, 168)
  await check(editor, '窗口与可见区域一起缩小时的输入框')
  await check(button('发送消息'), '窗口与可见区域一起缩小时的发送按钮')
  await visibleArea(page)
  for (const [height, top] of [
    [180, 33],
    [158, 62],
  ]) {
    await keyboard(height, top)
    await check(editor, '横屏对话输入')
    await check(button('发送消息'), '横屏发送')
    await check(card, '横屏输入区')
  }
  await editor.fill(draft.repeat(30))
  const inputScroll = card.locator('[data-input-scroll]')
  await check(inputScroll, '多行输入内容')
  assert.ok(await inputScroll.evaluate((e) => e.scrollHeight > e.clientHeight))
  await check(button('发送消息'), '长草稿发送')
  await keyboard()
  await page.setViewportSize({ width: 390, height: 844 })
  await keyboard(380, 60)
  await check(card, '切回竖屏后的多行输入区')
  assert.equal(await editor.innerText(), draft.repeat(30))
  await keyboard()
  console.log('首页提醒随地址栏收放，已有对话的长草稿与发送按钮在横竖屏可操作')
}

async function downloads() {
  const editor = page.locator('[data-composer-input]:visible').first()
  await editor.fill('交付回放 CSV')
  await button('发送消息').tap()
  const card = page.locator('[data-presented-file]').filter({ hasText: /\.csv/i }).last()
  await card.waitFor({ timeout: 60000 })
  await page.route(
    '**/api/huohuo/deliverables/download?*',
    (route) => route.fulfill({ status: 503 }),
    {
      times: 1,
    },
  )
  // A user can stop at a point where the action fits just above the composer.
  // Don't let locator auto-scrolling reveal feedback that the UI itself hid.
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await settle()
  const download = scope(card, '下载')
  await check(download, '初次下载')
  const point = await download.boundingBox()
  await page.touchscreen.tap(point.x + point.width / 2, point.y + point.height / 2)
  const retry = scope(card, '重试下载')
  await retry.waitFor()
  const visibleStatus = async (text) => {
    const message = card.getByRole('status').filter({ hasText: text })
    await message.waitFor()
    await settle()
    await fit(card, text)
    await check(message, text)
    assert.ok(
      await message.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 1))
      }),
      text + ' 末行没有露出',
    )
    assert.ok(
      await card.evaluate((el) => {
        const hints = el.querySelectorAll('[data-presented-description] > span')
        return el.scrollHeight <= el.clientHeight + 1 && !hints[1]?.getClientRects().length
      }),
      text,
    )
  }
  await visibleStatus('下载失败')
  await check(retry, '重试下载')
  const file = page.waitForEvent('download')
  await retry.tap()
  assert.match((await file).suggestedFilename(), /\.csv$/i)
  await visibleStatus('已交给浏览器保存')
  console.log('320px 文件卡片下载失败、重试、保存反馈通过')
}

try {
  await enter()
  await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  if (!ipad) {
    await page.setViewportSize(small)
    await settle()
    await button('打开菜单').waitFor()
  }
  page.setDefaultTimeout(10000)
  if (ipad) await attachments()
  else if (process.argv.includes('--deliverables')) await downloads()
  else if (process.argv.includes('--evidence')) await conversation()
  else if (process.argv.includes('--activity')) {
    await attachments()
    await mandates()
  } else {
    await picker()
    await settings()
    await reminders()
    await strategies()
    await failedPreview()
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
