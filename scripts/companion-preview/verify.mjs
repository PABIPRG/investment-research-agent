// Browser check for the self-contained file. No app, account or notification service.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const url = new URL('../../artifacts/companion-preview/火火-Statechart.html', import.meta.url).href
const executablePath = process.env.HUOHUO_BROWSER_PATH
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  args: ['--enable-unsafe-swiftshader'],
})
const errors = []
const context = await browser.newContext({
  viewport: { width: 728, height: 820 },
  locale: 'zh-CN',
  reducedMotion: 'no-preference',
  offline: true,
})
context.on('request', (request) => {
  if (!request.url().startsWith('data:') && request.url() !== url)
    errors.push(request.resourceType())
})
context.on('weberror', (event) => errors.push(event.error().message))
const page = await context.newPage()
// The player limits frame deltas to 50 ms, including under software WebGL.
page.setDefaultTimeout(60000)
const click = (selector) => page.locator(selector).click()
const select = (key) => click('[data-state="' + key + '"]')
const canvas = page.locator('#model')
const current = async (key, motion = key) => {
  const selector = 'main[data-scene="' + key + '"]'
  await page.locator(selector + ' #model[data-motion="' + motion + '"]').waitFor()
  assert.equal(await page.locator('.nodes [aria-pressed=true]').getAttribute('data-state'), key)
}
const launch = async () => {
  await page.goto(url)
  await page.locator('main[data-ready]').waitFor()
}
const verifySize = async (key, heights) => {
  await select(key)
  for (const [mode, height] of Object.entries(heights)) {
    await click('[data-size="' + mode + '"]')
    assert.equal((await canvas.boundingBox()).height, height)
  }
}

try {
  await launch()
  await current('thinking')
  assert.equal(await page.locator('[data-size=now]').getAttribute('aria-pressed'), 'true')
  assert.equal((await canvas.boundingBox()).height, 98)
  assert.equal(await page.locator('.nodes button').count(), 14)
  for (const [key, variants] of Object.entries({
    thinking: ['ponder', 'review', 'nibble'],
    working: ['write', 'check', 'pause'],
    finance: ['sum', 'verify'],
    filings: ['look-up', 'scan'],
    comparison: ['left-first', 'right-first'],
  })) {
    if (key !== 'thinking') await select(key)
    await current(key)
    for (const [index, variant] of variants.entries()) {
      assert.equal(await canvas.getAttribute('data-variant'), variant)
      assert.ok(
        (await page.locator('#status').innerText()).endsWith(index + 1 + '/' + variants.length),
      )
      await click('#replay')
    }
    assert.equal(await canvas.getAttribute('data-variant'), variants[0])
  }
  await click('#turn')
  assert.equal(await canvas.getAttribute('data-turn-count'), '1')
  await select('sigh')
  await current('sigh')
  await current('idle')
  console.log('Research variants, interaction and failure recovery passed.')
  await click('#tour')
  for (const key of [
    'idle',
    'listening',
    'thinking',
    'working',
    'finance',
    'filings',
    'comparison',
    'speaking',
    'awaiting_reply',
    'idle',
  ])
    await current(key)
  assert.equal(await page.locator('#tour').getAttribute('aria-pressed'), 'false')
  console.log('Conversation tour completed.')
  await verifySize('idle', { old: 112, now: 154 })
  await verifySize('awaiting_reply', { old: 86, now: 119 })
  await verifySize('finance', { old: 62, now: 98 })
  await click('#replay')
  const interrupted = await canvas.getAttribute('data-variant')
  await click('#compare')
  for (const [key, motion] of Object.entries({
    clue: 'gentle_knock',
    opportunity: 'discovery',
    risk: 'cautious',
    focus: 'cautious',
  })) {
    await current(key, motion)
    assert.equal(await page.locator('#stage[data-risk-focus]').count(), key === 'focus' ? 1 : 0)
    await page.locator('main[data-scene="' + key + '"][data-waiting]').waitFor()
    await current(key, 'awaiting_reply')
  }
  await page.locator('#compare[aria-pressed=false]').waitFor()
  await click('#close')
  await current('finance')
  assert.equal(await canvas.getAttribute('data-variant'), interrupted)
  console.log('Four notices played once, settled and returned to the interrupted scene.')
  await verifySize('focus', { old: 144, now: 189 })
  await click('[data-size=detail]')
  await click('#replay')
  await click('#pause')
  const marker = await page.locator('#dot').getAttribute('cx')
  await page.waitForTimeout(2600)
  assert.equal(await page.locator('#dot').getAttribute('cx'), marker)
  await current('focus', 'cautious')
  await click('#pause')
  await page.keyboard.press('Escape')
  await current('finance')
  await click('#compare')
  await select('comparison')
  await current('comparison')
  assert.equal(await page.locator('#compare').getAttribute('aria-pressed'), 'false')
  console.log('Sizes, pause and manual interruption passed.')
  await click('#replay')
  const selectedVariant = await canvas.getAttribute('data-variant')
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' })
  await page.locator('#compare:disabled').waitFor()
  assert.equal(await canvas.getAttribute('data-variant'), selectedVariant)
  await click('#pause')
  await page.locator('#compare:enabled').waitFor()
  assert.equal(await canvas.getAttribute('data-variant'), selectedVariant)
  // Opting in is local to this viewing. Opening the file again honors the OS setting.
  await launch()
  await page.locator('#compare:disabled').waitFor()
  await page.setViewportSize({ width: 390, height: 820 })
  await verifySize('idle', { old: 84, now: 112 })
  await verifySize('awaiting_reply', { old: 64, now: 91 })
  await verifySize('finance', { old: 44, now: 70 })
  await page.setViewportSize({ width: 728, height: 820 })
  await page.waitForFunction(
    () => document.querySelector('#model').getBoundingClientRect().height === 98,
  )
  await current('finance')
  await select('focus')
  await current('focus', 'cautious')
  assert.equal(await page.locator('[data-risk-focus]').count(), 0)
  for (const width of [320, 360, 390, 728, 1280]) {
    await page.setViewportSize({ width, height: 800 })
    for (const mode of ['detail', 'now']) {
      await click('[data-size="' + mode + '"]')
      if (mode === 'now') assert.equal((await canvas.boundingBox()).height, 189)
      const fits = await page.evaluate(() => {
        const box = (el) => el.getBoundingClientRect()
        const rows = [...document.querySelectorAll('[data-state]')].map(box)
        return (
          document.documentElement.scrollWidth <= innerWidth &&
          rows.every((a, i) =>
            rows.every(
              (b, j) =>
                i === j ||
                a.right <= b.left ||
                a.left >= b.right ||
                a.top >= b.bottom ||
                a.bottom <= b.top,
            ),
          )
        )
      })
      assert.ok(fits, 'Overflow or overlapping nodes at ' + width + ' / ' + mode)
    }
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await launch()
  await current('thinking')
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...options) {
      if (type === 'webgl2') return null
      return original.call(this, type, ...options)
    }
  })
  await page.reload()
  await page.locator('#fallback').waitFor()
  assert.ok(await page.locator('#poster').isVisible())
  assert.ok(await page.locator('#tour').isDisabled())
  assert.deepEqual(errors, [])
  console.log('Offline, dark, reduced motion, responsive layout, reload and WebGL fallback passed.')
} finally {
  await browser.close()
}
