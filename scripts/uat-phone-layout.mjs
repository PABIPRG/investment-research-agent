// Run only against the synthetic smoke-skills --serve --strategy fixture.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { controlBrowser, setPageScale, visibleArea } from './uat-dsh-browser.mjs'

const phone = { width: 430, height: 817 }
const out = resolve(process.env.HUOHUO_SMOKE_OUT ?? 'artifacts/skills-smoke')
const { browser, page, button, errors, enter, origin } = await controlBrowser(out, phone, {
  mobile: true,
})
const cdp = await page.context().newCDPSession(page)
const menu = page.locator('dialog[data-huohuo-menu][open]')
const editor = page.locator('[data-composer-input]:visible').first()
const home = page.locator('[data-huohuo-entry="ready"][data-arrival="true"]')
const panels = page.locator('dialog[open]')

async function readable(fields, label) {
  // The menu can close before the destination has finished loading its controls.
  await fields.first().waitFor({ state: 'visible' })
  const sizes = await fields.evaluateAll((list) =>
    list.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
  )
  assert.ok(sizes.length && sizes.every((size) => size >= 16), label + ' ' + sizes.join(', '))
}

// Assert geometry and actual hit testing before Playwright can auto-scroll a target.
async function reachable(target, label) {
  await target.waitFor()
  assert.ok(
    await target.evaluate((el) => {
      const r = el.getBoundingClientRect()
      const v = window.visualViewport
      return (
        r.left >= v.offsetLeft - 1 &&
        r.right <= v.offsetLeft + v.width + 1 &&
        r.top >= v.offsetTop - 1 &&
        r.bottom <= v.offsetTop + v.height + 1 &&
        el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
      )
    }),
    label + '超出可视范围或被遮挡',
  )
}

async function visit(name) {
  await button('打开菜单').tap()
  await menu.locator('nav button[title="' + name + '"]').tap()
  await menu.waitFor({ state: 'hidden' })
}

async function reminderEntry() {
  // This page loads before the app shell. Simulate a signed-out browser and a
  // denied clipboard without clearing cookies, entering a credential or copying.
  await page.route('**/api/huohuo/environment', (route) => route.fulfill({ status: 401 }))
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: null }))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(origin + '/huohuo/open')
  for (const name of ['前往动态', '返回火火首页']) {
    await reachable(page.getByRole('link', { name }), name)
  }
  await page.getByRole('link', { name: '前往动态' }).tap()
  await button('复制动态入口').tap()
  const manual = page.getByLabel('动态入口', { exact: true })
  await manual.waitFor()
  await page.locator('#login-help summary').tap()
  const input = page.getByLabel('已有登录链接', { exact: true })
  await input.tap()
  for (const viewport of [
    { width: 320, height: 568 },
    { width: 667, height: 320 },
  ]) {
    await page.setViewportSize(viewport)
    await readable(input.or(manual), '提醒入口登录与复制框')
    const submit = button('登录并查看动态')
    await submit.scrollIntoViewIfNeeded()
    await reachable(submit, '登录并查看动态')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  }
  console.log('提醒链接恢复、手动复制与登录框在手机横竖屏可读，未提交凭据')
}

const scale = (value) => setPageScale(page, cdp, value)

// CDP touch coordinates start at the visible origin. Avoid locator auto-scroll
// changing that origin between testing the target and dispatching the touch.
async function touchVisible(target, label) {
  await reachable(target, label)
  assert.ok(await target.isEnabled())
  const [x, y] = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    return [
      r.left + r.width / 2 - visualViewport.offsetLeft,
      r.top + r.height / 2 - visualViewport.offsetTop,
    ]
  })
  await page.touchscreen.tap(x, y)
}

const keyboard = (height, top) => visibleArea(page, height, { top, keyboard: true })
const bars = (height, options) => visibleArea(page, height, options)

async function swipe(from, to, x = 210) {
  const point = (y) => [{ x, y }]
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) })
  for (let step = 1; step <= 10; step++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: point(from + ((to - from) * step) / 10),
    })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function drawerRoundTrip() {
  const header = page.locator('[data-slot="sidebar"] > div > header')
  const trigger = button('打开菜单')
  const frame = page.locator('.pI_x6G_frame')
  await page.setViewportSize({ width: 430, height: 932 })
  await bars(817, { top: 115, event: 'visual' })
  const before = await header.boundingBox()
  const bar = await page.evaluateHandle(() => {
    const el = document.createElement('div')
    el.setAttribute('aria-hidden', 'true')
    el.style.cssText = 'position:fixed;inset:0 0 auto;height:115px;z-index:2147483647'
    document.body.append(el)
    return el
  })
  const restored = async (name) => {
    await menu.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => !history.state?.huohuoNavigationDrawer)
    // Some hosts finish changing their reported height after the browser
    // has restored the page's history entry. The top bar still blocks taps.
    await bars(0, { event: 'visual' })
    await reachable(trigger, name + '后打开菜单')
    await reachable(page.getByRole('link', { name: '火火，回到首页' }), name + '后品牌入口')
    await fitsViewport(frame, name + '后保留原可见范围', { top: 115 })
    assert.deepEqual(await header.boundingBox(), before, name + '后顶栏位置不变')
    await reachable(editor, name + '后输入框')
  }
  for (const action of ['点抽屉遮罩', '点关闭菜单', '浏览器返回', '按 Escape']) {
    await bars(817, { top: 115, event: 'visual' })
    await reachable(trigger, '打开抽屉')
    await trigger.tap()
    await menu.waitFor()
    if (action === '点抽屉遮罩') await page.touchscreen.tap(6, 435)
    else if (action === '点关闭菜单') await button('关闭菜单').tap()
    else if (action === '按 Escape') await page.keyboard.press('Escape')
    else await page.evaluate(() => history.back())
    await restored(action)
    if (action === '浏览器返回') {
      await page.evaluate(() => history.forward())
      await menu.waitFor()
      await reachable(button('关闭菜单'), '前进恢复抽屉')
      await page.touchscreen.tap(6, 435)
      await restored('前进恢复再关闭')
    }
  }
  await editor.tap()
  await keyboard(446, 0)
  await trigger.tap()
  await menu.waitFor()
  await fitsViewport(frame, '收键盘时打开抽屉仍避开浏览器顶栏', { top: 115 })
  await page.touchscreen.tap(6, 300)
  await restored('收键盘时立即点遮罩')
  await bars(845, { top: 87, event: 'visual' })
  await bar.evaluate((el) => {
    el.style.height = '87px'
  })
  await trigger.tap()
  await menu.waitFor()
  await page.touchscreen.tap(6, 435)
  await menu.waitFor({ state: 'hidden' })
  await bars(0, { event: 'visual' })
  await fitsViewport(frame, '连续打开抽屉使用本次工具栏高度', { top: 87 })
  await bar.evaluate((el) => el.remove())
  await bars(750, { top: 12, event: 'visual' })
  await fitsViewport(frame, '恢复正常尺寸时不能重复预留顶栏')
  await page.setViewportSize(phone)
  await bars(0, { event: 'orientationchange' })
  await fitsViewport(frame, '离开抽屉后清除旧的工具栏位置')
  await editor.tap()
  await keyboard(410, 0)
  await trigger.tap()
  await menu.waitFor()
  await page.touchscreen.tap(6, 200)
  await menu.waitFor({ state: 'hidden' })
  await keyboard()
  await fitsViewport(frame, '键盘收起后不能把键盘高度留在页面上方')
  console.log('抽屉遮罩、关闭、返回、前进及 Escape 后，品牌、菜单和输入框均可见可点')
}

async function settingsRoundTrip(search) {
  const frame = page.locator('.pI_x6G_frame')
  const settings = page.locator('.VOzbGW_panel')
  const close = settings.getByRole('button', { name: '关闭', exact: true })
  const title = page.getByRole('heading', { name: '验证与演进', exact: true })
  await page.setViewportSize({ width: 430, height: 932 })
  await bars(817, { top: 115, event: 'visual' })
  await fitsViewport(frame, '打开设置前的策略页')
  const before = await title.boundingBox()
  await button('打开菜单').tap()
  await menu.locator('button[aria-haspopup="dialog"]').tap()
  await settings.waitFor()
  // After the drawer releases its history entry the host can report the
  // entire screen, even though the native address bar still intercepts taps.
  const bar = await page.evaluateHandle(() => {
    const el = document.createElement('div')
    el.setAttribute('aria-hidden', 'true')
    el.style.cssText = 'position:fixed;inset:0 0 auto;height:115px;z-index:2147483647'
    document.body.append(el)
    return el
  })
  await bars(0, { event: 'visual' })
  await reachable(close, '工具栏下的设置关闭按钮')
  await reachable(settings.locator('.VOzbGW_navTitle'), '设置标题')
  await fitsViewport(frame, '设置下面的页面应保持原位', { top: 115 })
  const options = settings.locator('.VOzbGW_options')
  await swipe(855, 360)
  await page.waitForFunction(() => {
    const body = document.querySelector('.VOzbGW_options')
    return body.scrollTop > 0 && body.scrollTop + body.clientHeight >= body.scrollHeight - 1
  })
  await reachable(options.getByText(/当前版本/).last(), '通用设置末项')
  await reachable(close, '设置滚到底后关闭按钮')
  await page.touchscreen.tap(5, 420)
  await settings.waitFor({ state: 'hidden' })
  await fitsViewport(frame, '点遮罩后主页保留工具栏间距', { top: 115 })
  await reachable(button('打开菜单'), '关闭设置后主页面菜单')
  await reachable(page.getByRole('link', { name: '火火，回到首页' }), '关闭设置后品牌入口')
  assert.deepEqual(await title.boundingBox(), before, '关闭设置不能使策略页上移')
  assert.equal(await search.inputValue(), '白酒')
  await search.fill('')
  await search.blur()
  await button('银行短期动量').waitFor()
  const list = page.locator('main').filter({ has: title }).last()
  const position = await list.evaluate((el) => {
    el.scrollTop = 358
    return el.scrollTop
  })
  assert.ok(position > 0, '第二次打开设置前列表应有滚动距离')
  await touchVisible(button('打开菜单'), '从原页面再次打开菜单')
  await touchVisible(menu.locator('button[aria-haspopup="dialog"]'), '再次打开设置')
  await settings.getByText('工具与 Skill', { exact: true }).tap()
  const input = options.locator('input[type="search"]')
  await input.tap()
  await keyboard(446, 0)
  await reachable(close, '地址栏和键盘同时遮挡时的关闭按钮')
  await reachable(input, '地址栏和键盘之间的搜索框')
  await bars(421, { event: 'visual' })
  await reachable(close, '键盘改变窗口高度后的设置关闭按钮')
  await reachable(input, '键盘改变窗口高度后的设置搜索框')
  await keyboard()
  await input.blur()
  await settings.locator('.VOzbGW_navList').getByText('通用设置', { exact: true }).tap()
  await scale(1.5)
  // The native bar keeps its physical height during page zoom.
  await bar.evaluate((el) => {
    el.style.height = 115 / visualViewport.scale + 'px'
  })
  await reachable(close, '可见区域放大后关闭设置')
  await scale(1)
  await bar.evaluate((el) => {
    el.style.height = '115px'
  })
  await touchVisible(close, '设置右上角关闭')
  await settings.waitFor({ state: 'hidden' })
  await reachable(button('打开菜单'), '第二次关闭设置后主页面菜单')
  assert.equal(await list.evaluate((el) => el.scrollTop), position, '策略列表滚动位置应保留')
  await search.fill('白酒')
  await search.blur()
  await list.evaluate((el) => {
    el.scrollTop = 0
  })
  await bar.evaluate((el) => el.remove())
  await bars(758, { top: 15, event: 'visual' })
  await fitsViewport(frame, '工具栏恢复正常上报')
  await page.setViewportSize({ width: 844, height: 390 })
  await bars(0, { event: 'orientationchange' })
  await fitsViewport(frame, '横屏时释放竖屏工具栏间距')
  await page.setViewportSize(phone)
  console.log('设置标题、末项、遮罩和关闭键可用，返回策略页后保留顶栏、筛选和阅读位置')
}

async function strategyWithCollapsedToolbar(search) {
  await page.setViewportSize({ width: 430, height: 932 })
  await button('白酒动量评估').tap()
  const body = panels.locator('[data-detail-body]')
  const close = panels.locator(':scope > header > button')
  const back = button('返回策略列表')
  await body.waitFor()
  await bars(640, { event: 'visual' })
  await swipe(525, 300)
  await page.waitForFunction(() => document.querySelector('[data-detail-body]').scrollTop > 40)
  await reachable(back, '长内容滚动时的底部返回')
  await swipe(230, 565)
  await page.waitForFunction(() => document.querySelector('[data-detail-body]').scrollTop === 0)
  await bars(817, { top: 115, event: 'visual' })
  await reachable(close, '地址栏展开时的关闭按钮')
  await bars(0, { event: 'visual' })
  // A native toolbar can intercept gestures without reducing visualViewport.
  // Put the obstruction in the dialog's top layer, above the real close button.
  await panels.evaluate((dialog) => {
    const bar = document.createElement('div')
    bar.setAttribute('aria-hidden', 'true')
    bar.style.cssText = 'position:fixed;inset:0 0 auto;height:108px;z-index:9999;background:white'
    dialog.append(bar)
  })
  assert.ok(
    await close.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }),
    '测试应确实遮住顶部关闭按钮',
  )
  for (const name of ['交易记录', '进化记录', '策略规则']) {
    const tab = panels.getByRole('button', { name, exact: true })
    await touchVisible(tab, name)
    await panels.getByRole('button', { name, exact: true, pressed: true }).waitFor()
  }
  assert.ok(await body.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), '策略规则应为短页')
  assert.equal(await back.count(), 1, '短页无法靠滚动露出标题时仍应有底部返回入口')
  await swipe(365, 690)
  await touchVisible(back, '策略规则底部返回')
  await panels.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), '白酒')
  await button('白酒动量升级').tap()
  const parent = page.getByRole('dialog', { name: '白酒动量升级' })
  await parent.getByRole('button', { name: '策略家族树' }).tap()
  const tree = page.getByRole('dialog', { name: '策略家族树' })
  const link = tree.getByRole('button', { name: '白酒动量衍生', exact: true })
  await link.tap()
  await touchVisible(
    page
      .getByRole('dialog', { name: '白酒动量衍生' })
      .getByRole('button', { name: '返回策略家族树' })
      .last(),
    '衍生策略底部返回',
  )
  await page.getByRole('dialog', { name: '白酒动量衍生' }).waitFor({ state: 'hidden' })
  await reachable(link, '返回后保留家族树阅读位置')
  await touchVisible(
    tree.getByRole('button', { name: '返回白酒动量升级', exact: true }).last(),
    '家族树底部返回',
  )
  await tree.waitFor({ state: 'hidden' })
  await touchVisible(back, '原策略底部返回')
  await panels.waitFor({ state: 'hidden' })
  await page.setViewportSize(phone)
  console.log('顶部被遮挡时可滑动概览、切换短页、底部返回列表，衍生策略逐层返回')
}

async function longStrategyName() {
  const name = '白酒动量监测与观察策略'.repeat(10).slice(0, 100)
  await page.route(
    '**/api/huohuo/strategies',
    async (route) => {
      const data = await (await route.fetch()).json()
      data.strategies.find((s) => s.name === '白酒动量评估').name = name
      await route.fulfill({ json: data })
    },
    { times: 1 },
  )
  await page.getByLabel('更多页面操作').tap()
  await button('刷新记录').tap()
  await button(name).tap()
  const back = button('返回策略列表')
  const title = panels.locator(':scope > header h2 > span')
  assert.equal(await title.innerText(), name)
  const box = await title.boundingBox()
  await swipe(box.y + box.height - 4, box.y, box.x + box.width / 2)
  await page.waitForFunction(
    () => document.querySelector('dialog[open] > header h2 > span').scrollTop > 0,
  )
  await reachable(back, '滚动完整策略名称后的底部返回')
  for (const [width, height] of [
    [320, 568],
    [844, 390],
    [568, 320],
  ]) {
    await page.setViewportSize({ width, height })
    await scale(2)
    await reachable(panels.locator(':scope > header > button'), '长策略名称旁的关闭按钮')
    await reachable(back, '长策略名称下的底部返回')
    assert.ok(
      await panels.locator('[data-detail-body]').evaluate((el) => el.clientHeight >= 44),
      '标题不能占满正文',
    )
    await scale(1)
  }
  await touchVisible(back, '长名称策略返回')
  await panels.waitFor({ state: 'hidden' })
  await page.setViewportSize(phone)
  console.log('百字策略名称在横竖屏放大两倍时仍能阅读正文和返回')
}

async function fitsViewport(target, label, insets = {}) {
  const { left = 0, right = 0, top = 0, bottom = 0 } = insets
  const box = await target.evaluate((el) => {
    const r = el.getBoundingClientRect()
    const v = visualViewport
    return [
      r.left - v.offsetLeft,
      v.offsetLeft + v.width - r.right,
      r.top - v.offsetTop,
      v.offsetTop + v.height - r.bottom,
    ]
  })
  const expected = [left, right, top, bottom]
  assert.ok(
    box.every((n, i) => Math.abs(n - expected[i]) <= 1),
    label + ' ' + box.join(', '),
  )
}

async function mobileChrome() {
  const frame = page.locator('.pI_x6G_frame')
  await bars(710, { event: 'visual' })
  await fitsViewport(frame, '地址栏展开后的主界面')
  await bars(690, { top: 12, scale: 1.00001 })
  await fitsViewport(frame, '窗口单独变化、接近原始比例的主界面')
  await bars(704, { event: 'scroll' })
  await fitsViewport(frame, '仅在滚动时更新地址栏高度')
  await reachable(button('打开菜单'), '地址栏下的菜单按钮')
  await button('打开菜单').tap()
  await bars(660)
  await reachable(menu.locator('button[aria-haspopup="dialog"]'), '地址栏展开后的底部设置')
  await bars(0, { event: 'pageshow' })
  await fitsViewport(frame, '从后台恢复的主界面')
  await reachable(button('关闭菜单'), '恢复后的抽屉')
  await button('关闭菜单').tap()
  await menu.waitFor({ state: 'hidden' })
  await keyboard(398, 80)
  await fitsViewport(frame, '仅可见区域被键盘压缩')
  await bars(0, { event: 'pageshow' })
  await fitsViewport(frame, '回到前台后清除键盘占位')
  await bars(711, { event: 'orientationchange' })
  await bars(669, { event: 'none' })
  await page.waitForFunction(
    () =>
      Math.abs(
        document.querySelector('.pI_x6G_frame').getBoundingClientRect().height -
          visualViewport.height,
      ) < 1,
    undefined,
    { timeout: 2000 },
  )
  await bars(0, { event: 'visibilitychange' })
  await fitsViewport(frame, '地址栏动画结束后仅恢复可见状态')
  const safe = { top: 47, bottom: 34, left: 0, right: 0 }
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: safe })
  await bars(0)
  await fitsViewport(frame, '上下安全区', safe)
  await button('打开菜单').tap()
  await reachable(button('关闭菜单'), '安全区内的抽屉')
  const drawer = await menu.boundingBox()
  assert.ok(drawer.y >= safe.top && drawer.y + drawer.height <= phone.height - safe.bottom + 1)
  await button('关闭菜单').tap()
  await menu.waitFor({ state: 'hidden' })
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
  await bars(0)
  await fitsViewport(frame, '安全区消失')
  await page.setViewportSize({ width: 844, height: 390 })
  const landscape = { left: 47, right: 47, top: 0, bottom: 21 }
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: landscape })
  await bars(337)
  await fitsViewport(frame, '横屏安全区', landscape)
  await reachable(button('打开菜单'), '横屏菜单按钮')
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: {} })
  await bars(0)
  await page.setViewportSize(phone)
  console.log('地址栏展开、收起、延迟更新、返回前台和横竖屏安全区通过')
}

async function references() {
  await button('添加引用或资料').tap()
  const actions = page.locator('[data-huohuo-composer-menu] [role=menu]')
  await actions.getByRole('menuitem', { name: /引用委托/ }).tap()
  const picker = page.getByRole('dialog', { name: '引用委托' })
  const search = picker.getByRole('combobox', { name: '搜索委托' })
  await readable(search, '委托搜索')
  await keyboard(305, 68)
  await reachable(search, '竖屏引用搜索')
  await page.setViewportSize({ width: 844, height: 390 })
  await keyboard(158, 128)
  await reachable(picker, '横屏引用面板')
  await reachable(search, '横屏引用搜索')
  await search.fill('合成检索')
  await reachable(button('返回添加菜单'), '引用返回')
  await button('返回添加菜单').tap()
  await reachable(actions.getByRole('menuitem', { name: /添加资料/ }), '横屏添加资料')
  await page.keyboard.press('Escape')
  await actions.waitFor({ state: 'hidden' })
  await keyboard()
  await page.setViewportSize(phone)

  // Replay the same local display event as a draft chip without submitting a message.
  await page.evaluate(() => {
    const detail = {
      sourceLabel: '验证与演进',
      pageTitle: '合成策略',
      text: '长摘录需要滚动查看。'.repeat(100),
      context: { section: '研究记录', surrounding: '合成语境'.repeat(60) },
    }
    window.dispatchEvent(new CustomEvent('huohuo-selection-preview', { detail }))
  })
  const preview = page.getByRole('dialog', { name: /摘录详情/ })
  const close = preview.getByRole('button', { name: '关闭' })
  await bars(689, { event: 'visual' })
  await reachable(preview, '地址栏下的摘录')
  await reachable(close, '长摘录关闭')
  await page.setViewportSize({ width: 844, height: 390 })
  await keyboard(176, 42)
  const lastRow = preview.locator('dd').last()
  await lastRow.evaluate((row) => row.scrollIntoView({ block: 'end' }))
  await reachable(close, '横屏摘录关闭')
  await reachable(preview.getByRole('button', { name: '复制摘录' }), '横屏复制摘录')
  await close.tap()
  await preview.waitFor({ state: 'hidden' })
  await keyboard()
  await page.setViewportSize(phone)
  console.log('引用委托搜索、返回菜单与长摘录滚动关闭通过')
}

try {
  await enter()
  await home.waitFor()
  for (const [width, height] of [
    [320, 568],
    [390, 729],
    [844, 390],
    [430, 817],
  ]) {
    await page.setViewportSize({ width, height })
    await readable(editor, '触屏聊天框')
    await editor.tap()
    await editor.blur()
    await reachable(page.getByRole('link', { name: '火火，回到首页' }), '首页品牌')
    await reachable(button('打开菜单'), '菜单入口')
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    if (width <= 600) {
      for (const item of ['隐藏金额', '刷新账户行情']) {
        const rect = await button(item).boundingBox()
        assert.ok(rect.width >= 40 && rect.height >= 40, item + '触摸区域太小')
      }
    }
  }
  console.log('首页聚焦、失焦、旋转与账户触摸区域通过')
  await mobileChrome()
  await drawerRoundTrip()
  await references()
  await editor.tap()
  for (const [height, top] of [
    [425, 0],
    [425, 124],
    [288, 165],
  ]) {
    await keyboard(height, top)
    await reachable(editor, '键盘上方的聊天框')
    await reachable(button('添加引用或资料'), '聊天工具栏')
    await reachable(page.locator('[data-composer-card]:visible').first(), '聊天输入和发送区')
  }
  await keyboard()
  await editor.blur()
  await reachable(button('打开菜单'), '收起键盘后的菜单')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.setViewportSize({ width: 667, height: 320 })
  await editor.tap()
  await keyboard(158, 62)
  await reachable(editor, '横屏聊天框')
  await reachable(page.locator('[data-composer-card] button').last(), '横屏发送按钮')
  await page.waitForFunction(
    () => {
      const actor = document.querySelector('[data-huohuo-global-companion]')
      const body = document.querySelector('[data-huohuo-chat-body]')
      return (
        !actor ||
        getComputedStyle(actor).visibility === 'hidden' ||
        actor.getBoundingClientRect().top >= body.getBoundingClientRect().top - 1
      )
    },
    undefined,
    { timeout: 2500 },
  )
  await keyboard()
  await editor.blur()
  await page.setViewportSize(phone)
  console.log('模拟键盘弹出、平移、收起通过')
  await button('打开菜单').tap()
  await menu.waitFor()
  await scale(16 / 14)
  await reachable(button('关闭菜单'), '菜单关闭')
  await reachable(menu.locator('button[aria-haspopup="dialog"]'), '底部设置入口')
  await scale(1)
  await keyboard(185, 55)
  await menu.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await reachable(menu.locator('button[aria-haspopup="dialog"]'), '横屏菜单底部')
  await keyboard()
  await menu.locator('button[aria-haspopup="dialog"]').tap()
  const settings = page.locator('.VOzbGW_panel')
  await settings.waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await keyboard(260, 70)
  assert.ok(
    await settings.locator('.VOzbGW_options').evaluate((el) => el.clientHeight >= 88),
    '设置导航不能挤掉全部选项',
  )
  await reachable(settings.getByRole('button', { name: '关闭', exact: true }), '设置关闭按钮')
  await keyboard()
  for (const zoom of [1.5, 2]) {
    await scale(zoom)
    const title = settings.locator('.VOzbGW_navTitle')
    const action = settings.locator('.VOzbGW_actions button').first()
    await reachable(action, '放大后设置操作')
    const text = await title.evaluate((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const { right, bottom } = range.getBoundingClientRect()
      return { right, bottom }
    })
    const box = await action.boundingBox()
    assert.ok(box.x >= text.right || box.y >= text.bottom, '设置操作不得遮住标题')
    assert.ok(
      await settings
        .locator('.VOzbGW_options')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      '放大后的通用设置不应横向溢出',
    )
  }
  const sections = settings.locator('.VOzbGW_navList')
  await sections.getByText('工具与 Skill', { exact: true }).tap()
  await settings.locator('input[type="search"]').waitFor()
  assert.ok(
    await settings
      .locator('.VOzbGW_options')
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    '放大后的工具目录筛选不能超出设置区域',
  )
  await sections.getByText('通用设置', { exact: true }).tap()
  await scale(1)
  await settings.getByRole('button', { name: '关闭', exact: true }).tap()
  await settings.waitFor({ state: 'hidden' })
  await page.setViewportSize(phone)
  await button('历史对话').tap()
  await scale(1.25)
  await reachable(button('关闭历史对话'), '关闭历史对话')
  await scale(1)
  await button('关闭历史对话').tap()
  console.log('缩放后菜单与历史对话可操作')
  await visit('持仓与自选')
  await readable(page.getByLabel('搜索证券', { exact: true }), '持仓搜索')
  await button('添加持仓').first().tap()
  const holding = page.getByRole('dialog', { name: '添加持仓' })
  await holding.waitFor()
  await readable(holding.locator('input:visible, textarea:visible'), '持仓表单')
  await holding.locator('textarea').tap()
  await keyboard(410, 84)
  await reachable(holding.locator('textarea'), '正在填写的持仓说明')
  await reachable(holding.getByRole('button', { name: '取消' }), '键盘上方的持仓操作')
  await keyboard()
  await scale(1.25)
  await reachable(holding.getByRole('button', { name: '取消' }), '持仓取消按钮')
  await reachable(holding.locator('header > button').first(), '持仓关闭按钮')
  await scale(1)
  await holding.getByRole('button', { name: '取消' }).tap()
  console.log('持仓搜索、表单与取消通过')
  await visit('验证与演进')
  const search = page.getByLabel('搜索策略或证券')
  await search.waitFor()
  await readable(search, '策略搜索')
  await search.tap()
  await search.fill('白酒')
  await search.blur()
  await settingsRoundTrip(search)
  await button('白酒动量评估').tap()
  await panels.locator('[data-detail-body]').waitFor()
  await bars(640, { top: 27, event: 'visual' })
  await fitsViewport(panels, '有偏移的策略详情')
  const route = panels.locator('[data-route-disclosure]')
  const toggle = route.locator('summary')
  await reachable(route.locator('[data-route-node][aria-current]'), '地址栏下的当前进化阶段')
  await toggle.tap()
  assert.equal(await route.evaluate((el) => el.open), false)
  await bars(0)
  await page.setViewportSize({ width: 844, height: 390 })
  assert.equal(await route.evaluate((el) => el.open), false, '旋转后保持主动收起的路线')
  await reachable(button('返回策略列表'), '横屏策略详情底部返回')
  await toggle.tap()
  await route.locator('[data-route-edge="evolution"] svg').waitFor()
  await page.setViewportSize(phone)
  await route.locator('[data-route-edge="evolution"] svg').waitFor()
  await bars(640, { top: 27, event: 'visual' })
  await reachable(route.locator('[data-route-node][aria-current]'), '旋转后恢复进化路线')
  console.log('策略进化路线随横竖屏切换，保留展开选择且当前阶段可见')
  await panels.getByRole('button', { name: '更多操作' }).tap()
  await bars(406, { top: 19, event: 'visual' })
  await reachable(panels.locator('[data-menu-panel]'), '地址栏变化后的更多操作')
  await page.keyboard.press('Escape')
  await bars(0)
  await scale(16 / 14)
  await reachable(panels.locator(':scope > header > button'), '策略详情关闭按钮')
  await page.setViewportSize({ width: 320, height: 820 })
  for (const zoom of [1.5, 2]) {
    await scale(zoom)
    const body = panels.locator('[data-detail-body]')
    await reachable(button('返回策略列表'), '放大后的策略详情底部返回')
    assert.ok(
      await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      `320px 放大 ${zoom} 倍后策略详情不能整体横向溢出`,
    )
    for (const name of ['概览', '交易记录', '进化记录', '策略规则']) {
      const tab = panels.getByRole('button', { name, exact: true })
      await tab.scrollIntoViewIfNeeded()
      await reachable(tab, '放大后的' + name)
      assert.ok(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
    assert.ok(
      await route
        .locator('[data-route-node]')
        .evaluateAll((nodes) => nodes.every((el) => el.scrollWidth <= el.clientWidth + 1)),
      '放大后路线文字应留在节点内',
    )
  }
  await scale(1)
  await page.setViewportSize(phone)
  await panels.locator(':scope > header > button').tap()
  assert.equal(await search.inputValue(), '白酒')
  await strategyWithCollapsedToolbar(search)
  await search.fill('')
  await longStrategyName()
  await button('新增策略').tap()
  const create = page.getByRole('dialog', { name: '保存策略' })
  await create.getByLabel('策略名称').fill('手机布局验证')
  await create.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
  await create.getByRole('option').filter({ hasText: '贵州茅台' }).tap()
  const rationale = create.getByLabel('研究假设')
  await rationale.fill('核对均线交叉后的趋势')
  await rationale.blur()
  for (const height of [689, 756, 695, 817]) {
    await bars(height)
    await reachable(create.locator(':scope > header > button'), '地址栏变化后的策略关闭按钮')
    await reachable(button('预览策略'), '地址栏变化后的底部策略按钮')
  }
  await bars(0, { event: 'pageshow' })
  await rationale.tap()
  await keyboard(410, 106)
  await reachable(rationale, '研究假设')
  await reachable(button('预览策略'), '输入时的预览策略')
  await keyboard()
  await page.setViewportSize({ width: 932, height: 330 })
  await rationale.tap()
  await keyboard(185, 55)
  await reachable(rationale, '横屏编辑研究假设')
  await reachable(button('预览策略'), '横屏预览策略')
  await keyboard()
  await page.setViewportSize(phone)
  await scale(16 / 14)
  await create.locator('[data-detail-body]').evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await touchVisible(button('预览策略'), '预览策略')
  await button('暂不执行').waitFor()
  await reachable(button('确认执行'), '确认策略')
  await touchVisible(button('暂不执行'), '暂不执行')
  await create.waitFor({ state: 'hidden' })
  await scale(1)
  console.log('触屏放大时可预览和取消策略，未提交')
  await visit('对话')
  await home.waitFor()
  await readable(editor, '返回首页的聊天框')
  await reachable(editor, '返回首页的聊天框')
  await reachable(button('打开菜单'), '返回首页的菜单')
  await reminderEntry()
  assert.deepEqual(errors, [])
  console.log('策略搜索、详情、返回首页通过')
} finally {
  await browser.close()
}
