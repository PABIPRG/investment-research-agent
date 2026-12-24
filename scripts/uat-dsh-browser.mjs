import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

// Only drive the isolated smoke-skills fixture, including its first-run workspace.
export async function controlBrowser(
  out,
  viewport,
  { reducedMotion = 'reduce', mobile = false, useWebKit = false } = {},
) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  assert.equal(runtime.model, 'controlled')
  assert.equal(runtime.provider, 'synthetic')
  const url = new URL(runtime.launchUrl)
  assert.equal(url.origin, 'http://127.0.0.1:' + runtime.web)
  assert.ok(url.searchParams.get('token'), '受控实例缺少启动凭据')
  const { chromium, webkit } = await import(process.env.HUOHUO_PLAYWRIGHT ?? 'playwright')
  const executablePath = process.env.HUOHUO_BROWSER_PATH
  const browser = useWebKit
    ? await webkit.launch({ headless: true })
    : await chromium.launch({
        headless: true,
        ...(executablePath ? { executablePath } : { channel: 'chrome' }),
      })
  const page = await browser.newPage({
    locale: 'zh-CN',
    viewport,
    reducedMotion,
    isMobile: mobile,
    hasTouch: mobile,
  })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const button = (name) => page.getByRole('button', { name, exact: true })
  async function ready() {
    await page.locator('[data-huohuo-navigation]').waitFor()
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('[role="dialog"] button')].some(
          (el) => el.textContent === '继续',
        ) ||
        [
          ...document.querySelectorAll(
            '[contenteditable="true"], [data-huohuo-chat-body] form input',
          ),
        ].some((el) => el.offsetHeight && !el.closest('[inert]')),
    )
    const notice = button('继续')
    if (await notice.isVisible()) {
      await notice.click()
      await notice.waitFor({ state: 'hidden' })
    }
    await page.locator('[data-workspaces="ready"]').waitFor()
    await page
      .locator('[data-huohuo-chat-body] form input:visible, [contenteditable=true]:visible')
      .first()
      .waitFor()
    if (await button('使用这个文件夹').isVisible()) {
      const folder = page.getByLabel('对话工作区目录', { exact: true })
      // Wait for the first-run notice to release pointer and keyboard input.
      await folder.click()
      await folder.fill(join(runtime.instance, 'workspace'))
      await button('使用这个文件夹').click()
    }
    await page.locator('[contenteditable="true"]').first().waitFor()
    assert.equal(new URL(page.url()).searchParams.has('token'), false)
    const collapse = button('收起这条提醒，事项仍保留').first()
    if (await collapse.isVisible()) await collapse.click()
  }
  async function enter() {
    await page.goto(runtime.launchUrl).catch(() => {
      throw new Error('无法打开受控预览的认证入口')
    })
    await ready()
    await page.reload()
    await ready()
  }
  return { browser, page, button, errors, enter, origin: url.origin }
}

// Chromium exposes the new scale before the resize event reaches the dialog.
// Check the rendered frame without auto-scrolling the element into view.
export async function setPageScale(page, session, value) {
  await session.send('Emulation.setPageScaleFactor', { pageScaleFactor: value })
  await page.waitForFunction((n) => Math.abs(visualViewport.scale - n) < 0.01, value)
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  )
}

// Model iOS toolbar transitions without resizing the CSS layout viewport.
// The keyboard may change visualViewport alone, while the address bar can
// move both JS heights before 100dvh catches up. A zero height restores both.
export async function visibleArea(
  page,
  height = 0,
  { top = 0, keyboard = false, event = 'resize', scale = 1 } = {},
) {
  await page.evaluate(
    ({ height, top, keyboard, event, scale }) => {
      const v = visualViewport
      window.__huohuoOriginalHeight ??= Object.getOwnPropertyDescriptor(window, 'innerHeight')
      Object.defineProperty(
        window,
        'innerHeight',
        height && !keyboard ? { value: height, configurable: true } : window.__huohuoOriginalHeight,
      )
      for (const [name, value] of Object.entries({ height, offsetTop: top, scale })) {
        delete v[name]
        if (height) Object.defineProperty(v, name, { value, configurable: true })
      }
      if (keyboard || event === 'visual') {
        v.dispatchEvent(new Event('resize'))
        if (keyboard) v.dispatchEvent(new Event('scroll'))
      } else if (event === 'visibilitychange') document.dispatchEvent(new Event(event))
      else if (event !== 'none') window.dispatchEvent(new Event(event))
      return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    },
    { height, top, keyboard, event, scale },
  )
}

// Resolve runtime theme variables in Chromium so this also catches theme changes.
export async function theme(locator, expected) {
  const result = await locator.evaluate(async (el, expected) => {
    // A theme change may still be interpolating a tab's foreground color.
    await Promise.allSettled(
      el
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    )
    const probe = document.createElement('span')
    document.body.appendChild(probe)
    try {
      const style = getComputedStyle(el)
      return Object.entries(expected).map(([property, token]) => {
        const value = style.getPropertyValue('--dsw-alias-' + token).trim()
        probe.style.color = value
        return {
          property,
          token,
          value,
          actual: style[property],
          wanted: getComputedStyle(probe).color,
        }
      })
    } finally {
      probe.remove()
    }
  }, expected)
  for (const { property, token, value, actual, wanted } of result) {
    assert.ok(value, '缺少 DSH 颜色 ' + token)
    assert.equal(actual, wanted, property + ' 应跟随 ' + token)
  }
}
