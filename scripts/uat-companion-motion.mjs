// Real local DSH shell with a synthetic LLM, delayed tool replies and a controlled in-app feed.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

const actor = '[data-huohuo-global-companion]'
const editor = '[contenteditable="true"]:visible'
const card = 'aside[data-huohuo-reminder]'
const desktop = { width: 1366, height: 900 }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function checkActor(page, height, home = false) {
  const measure = ({ actor, height, home, report }) => {
    const rect = (selector) => document.querySelector(selector)?.getBoundingClientRect()
    const box = rect(actor)
    const anchor = document.querySelector('[data-huohuo-conversation]')?.dataset.companionTarget
    const text = home
      ? rect('[data-huohuo-arrival] h2')
      : Array.from(document.querySelectorAll('[data-chat-node-key]'))
          .find((el) => el.dataset.chatNodeKey === anchor)
          ?.getBoundingClientRect()
    const seat = rect('[data-composer-seat]')
    const bounds = {
      height: box?.height,
      left: box?.left,
      textGap: text?.left - box?.right,
      composerGap: seat?.top - box?.bottom,
      markOffset: home ? box?.left - rect('[data-huohuo-welcome-mark]')?.left : undefined,
    }
    if (report) return bounds
    return (
      Math.round(bounds.height) === height &&
      bounds.left >= 0 &&
      bounds.textGap >= (home ? -1 : 4) &&
      bounds.composerGap >= -1 &&
      (!home || Math.abs(bounds.markOffset) <= 1)
    )
  }
  const args = { actor, height, home }
  try {
    await page.waitForFunction(measure, args, { timeout: 3500 })
  } catch (error) {
    console.log('actor geometry', await page.evaluate(measure, { ...args, report: true }))
    throw error
  }
}

export async function verifyMotion(out) {
  const { browser, page, button, errors, enter } = await controlBrowser(out, desktop, {
    reducedMotion: 'no-preference',
  })
  const { send } = stockListControls(page, button)
  const report = {
    status: 'failed',
    model: 'controlled',
    tools: 'synthetic',
    notifications: 'synthetic',
    checks: [],
  }
  const pass = (name) => {
    report.checks.push(name)
    console.log('passed:', name)
  }
  const shot = (name) => page.screenshot({ path: join(out, name + '.png'), timeout: 5000 })
  const ctx = page.context()
  const feed = { scope: '7'.repeat(32), items: [] }
  await ctx.route('**/api/huohuo/app-notifications', (route) => route.fulfill({ json: feed }))
  await ctx.route('**/api/huohuo/app-notification-command', (route) => {
    const { id } = route.request().postDataJSON()
    feed.items = feed.items.filter((r) => r.id !== id)
    return route.fulfill({ json: { ok: true } })
  })
  await ctx.addInitScript(() => {
    window.focusBursts = 0
    new MutationObserver((records) => {
      for (const r of records) if (r.oldValue === null) window.focusBursts++
    }).observe(document, {
      attributes: true,
      attributeFilter: ['data-risk-focus'],
      attributeOldValue: true,
      subtree: true,
    })
  })
  const canvas = page.locator(actor + ' canvas')
  const playing = async (name) => {
    await page.locator(actor + ' canvas[data-motion="' + name + '"]').waitFor({ timeout: 6500 })
    if (['thinking', 'finance', 'filings', 'comparison'].includes(name))
      await page
        .locator(actor + ' canvas[data-motion="' + name + '"][data-variant]:not([data-variant=""])')
        .waitFor({ timeout: 1200 })
    return canvas.getAttribute('data-variant')
  }
  try {
    await enter()
    await page.locator(actor + ' [data-companion-model="ready"]').waitFor({ timeout: 30000 })
    assert.equal(await page.locator(actor).count(), 1)
    await checkActor(page, 154, true)
    await shot('home')
    await page.setViewportSize({ width: 390, height: 844 })
    await checkActor(page, 112, true)
    await shot('mobile-home')
    await page.setViewportSize(desktop)
    await checkActor(page, 154, true)
    pass('首页单一角色放大，桌面和手机上标题、输入框均无遮挡')
    let previous
    for (const [motion, label] of [
      ['finance', '核对近 3 期财报'],
      ['filings', '查阅近 7 天公告'],
      ['comparison', '对照 2 家公司'],
    ]) {
      await send('受控回放，核对第 ' + report.checks.length + ' 项')
      const thinking = await playing('thinking')
      assert.ok(thinking && thinking !== previous, '相邻两轮思考开场重复了 ' + thinking)
      previous = thinking
      const variant = await playing(motion)
      assert.ok(variant)
      await page.locator('[data-hh-study="' + motion + '"]').waitFor({ timeout: 1500 })
      assert.equal(await page.locator('[data-huohuo-progress]').innerText(), label)
      await sleep(450)
      assert.equal(await canvas.getAttribute('data-variant'), variant)
      await checkActor(page, 98)
      await shot(motion)
      if (motion === 'finance') {
        await page.setViewportSize({ width: 412, height: 820 })
        await sleep(220)
        await checkActor(page, 70)
        assert.equal(await canvas.getAttribute('data-variant'), variant)
        assert.ok(
          await page
            .locator('[data-huohuo-progress]')
            .evaluate((el) => el.scrollWidth <= el.clientWidth),
        )
        await shot('mobile-study')
        await page.setViewportSize(desktop)
      }
      await playing('idle')
      assert.equal(await page.locator('[data-hh-study]').count(), 0)
      pass(label + '与正在执行的调用、角色、进度一致，结束后回到待机')
    }
    await page.setViewportSize({ width: 320, height: 640 })
    await checkActor(page, 70)
    assert.ok(
      await page
        .locator('[data-composer-card]')
        .evaluate(
          (el) =>
            el.getBoundingClientRect().width >= innerWidth - 52 &&
            el.scrollWidth <= el.clientWidth + 1,
        ),
    )
    await shot('narrow-chat')
    const draft = page.locator(editor).first()
    await draft.fill('保留这段草稿')
    await page.setViewportSize({ width: 320, height: 320 })
    await page.locator(actor).waitFor({ state: 'hidden', timeout: 3500 })
    await page.setViewportSize({ width: 320, height: 640 })
    await checkActor(page, 70)
    assert.equal(await draft.innerText(), '保留这段草稿')
    await draft.fill('')
    pass('输入区上方放不下角色时让位，窗口恢复后角色和草稿都在')
    await page.setViewportSize(desktop)
    await checkActor(page, 98)
    await send('受控回放，等我选择下一项')
    const question = page.locator('[data-question-key] > section')
    await question.waitFor({ timeout: 9000 })
    await playing('awaiting_reply')
    for (const [viewport, height] of [
      [desktop, 119],
      [{ width: 390, height: 844 }, 91],
    ]) {
      await page.setViewportSize(viewport)
      await page.waitForFunction(
        ({ actor, height }) => {
          const box = document.querySelector(actor)?.getBoundingClientRect()
          const card = document
            .querySelector('[data-question-key] > section')
            ?.getBoundingClientRect()
          return (
            box &&
            card &&
            Math.round(box.height) === height &&
            box.left >= 0 &&
            box.top >= 0 &&
            box.top + height * 0.69 <= card.top
          )
        },
        { actor, height },
        { timeout: 4000 },
      )
      await shot('question-' + viewport.width)
    }
    await question.getByRole('radio', { name: '现金流', exact: true }).click()
    await page.keyboard.press('Enter')
    await question.waitFor({ state: 'hidden' })
    await playing('idle')
    await page.setViewportSize(desktop)
    await checkActor(page, 98)
    pass('窄屏输入区域保持可用，待回复时火火移到问题上方，选择后回到聊天位置')
    await verifyReminders({ page, ctx, button, feed, playing, shot, pass })
    assert.deepEqual(errors, [])
    report.status = 'passed'
  } catch (error) {
    await shot('failure').catch(() => {})
    console.log('motion', await canvas.evaluate((el) => ({ ...el.dataset })).catch(() => null))
    console.log(
      'reminder',
      await page
        .locator('[data-huohuo-reminder]')
        .evaluateAll((els) => els.map((el) => [el.dataset, el.innerText])),
    )
    throw error
  } finally {
    await writeFile(join(out, 'motion-report.json'), JSON.stringify(report, null, 2))
    await browser.close()
  }
}

function sample(id, level, focus = false) {
  const now = Date.now() / 1000
  const reason = { risk: 'stop_loss', opportunity: 'low_buy', clue: 'price_condition' }[level]
  return {
    id: 'decision:' + id,
    decision_id: id,
    mandate_id: 'plan-' + id,
    kind: 'mandate',
    persistent: true,
    created_at: now,
    title:
      id + { risk: '跌破止损线', opportunity: '到达低吸观察价', clue: '到你设定的价位了' }[level],
    body: '价格已到 9.20 元，提醒价是 9.40 元。',
    emphasis: {
      level,
      reason,
      line: 9.4,
      value: 9.2,
      source_at: now - 2,
      expires_at: now + 120,
      focus,
    },
  }
}
async function verifyReminders({ page, ctx, button, feed, playing, shot, pass }) {
  const current = page.locator(card)
  const bursts = (p = page) => p.evaluate(() => window.focusBursts)
  async function refresh(...items) {
    feed.items = items
    const fetched = page.waitForResponse((r) => r.url().endsWith('/app-notifications'), {
      timeout: 5000,
    })
    await page.evaluate(() => window.dispatchEvent(new Event('huohuo-attention-changed')))
    const response = await fetched
    await response.finished()
    return response.status()
  }
  async function expectCard(row) {
    await current.filter({ hasText: row.title }).waitFor({ timeout: 5000 })
    assert.equal(await current.getAttribute('data-reminder-level'), row.emphasis?.level ?? null)
  }
  const settle = () => current.getByRole('button', { name: '收起', exact: true }).click()
  const clue = sample('普通样例', 'clue'),
    opportunity = sample('观察样例', 'opportunity')
  const risk = sample('持仓样例', 'risk', true)
  await page.locator('[data-huohuo-conversation] h1').click()
  await refresh(clue)
  await expectCard(clue)
  await playing('gentle_knock')
  await sleep(780)
  await shot('clue')
  await refresh(clue, opportunity)
  await expectCard(opportunity)
  await playing('discovery')
  await sleep(660)
  await shot('opportunity')
  assert.equal(await bursts(), 0)
  pass('普通敲窗和重点机会两种表达，强调不占满屏')
  await refresh(clue, opportunity, risk)
  await expectCard(risk)
  await page.locator('[data-risk-focus]').waitFor({ timeout: 1700 })
  assert.match(await current.innerText(), /止损线/)
  assert.match(await current.innerText(), /9\.20 元/)
  assert.match(await current.innerText(), /9\.40 元/)
  await sleep(225)
  await shot('focus')
  await playing('cautious')
  await page.locator('[data-risk-focus]').waitFor({ state: 'detached', timeout: 2000 })
  assert.equal(await bursts(), 1)
  await shot('risk')
  const bounds = await current.boundingBox(),
    box = await page.locator(editor).first().boundingBox()
  assert.equal(Math.round((await page.locator(actor).boundingBox()).height), 189)
  assert.ok(bounds.y + bounds.height < box.y)
  assert.ok(await current.getByRole('button', { name: '查看这次提醒' }).isEnabled())
  pass('风险立即排到最前、边缘提示自行退去，价格与入口保留，输入区无遮挡')
  await settle()
  await page.locator('[data-huohuo-reminder="collapsed"]').click()
  await expectCard(opportunity)
  await settle()
  await page.locator('[data-huohuo-reminder="collapsed"]').click()
  await expectCard(clue)
  await settle()
  await current.waitFor({ state: 'hidden' })
  await playing('idle')
  pass('收起后恢复其余提醒及原来的角色')
  const input = page.locator(editor).first()
  const draft = '我还在输入，不要抢走光标'
  await input.fill(draft)
  const writing = sample('输入期间', 'risk', true)
  await refresh(writing)
  await expectCard(writing)
  assert.ok(await input.evaluate((el) => el.contains(document.activeElement)))
  assert.equal(await input.innerText(), draft)
  await input.fill('')
  await input.blur()
  await sleep(350)
  assert.equal(await bursts(), 1)
  await refresh()
  await current.waitFor({ state: 'hidden' })
  pass('风险保留输入焦点和草稿，结束输入也不补播')
  await button('设置').first().click()
  const dialog = page.locator('dialog[open], [role="dialog"][aria-modal=true]').first()
  await dialog.waitFor({ timeout: 4000 })
  const masked = sample('设置期间', 'risk', true)
  await refresh(masked)
  await page.waitForFunction(
    (id) =>
      Object.keys(localStorage).some(
        (k) => k.endsWith(':presented') && localStorage[k].includes('focus:' + id),
      ),
    masked.id,
    { timeout: 3500 },
  )
  assert.equal(await bursts(), 1)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden', timeout: 4000 })
  await expectCard(masked)
  assert.equal(await bursts(), 1)
  pass('设置弹窗关闭后只保留卡片，不补播聚焦')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const quiet = sample('减少动画', 'risk', true)
  await refresh(quiet)
  await expectCard(quiet)
  await shot('reduced')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  assert.equal(await bursts(), 1)
  const unknown = { ...sample('来源未知', 'risk', true), emphasis: undefined }
  await refresh(unknown)
  await expectCard(unknown)
  const local = sample('普通止损', 'risk')
  local.emphasis.expires_at = Date.now() / 1000 + 1.2
  await refresh(local)
  await expectCard(local)
  await page.locator(card + ':not([data-reminder-level])').waitFor({ timeout: 3000 })
  assert.equal(await bursts(), 1)
  pass('减少动画、来源不明和一般风险无聚焦，到期自动恢复中性表达')
  const reconnect = sample('断线期间', 'risk', true)
  await page.route(
    '**/api/huohuo/app-notifications',
    (route) => route.fulfill({ status: 503, json: {} }),
    { times: 1 },
  )
  assert.equal(await refresh(reconnect), 503)
  await refresh(reconnect)
  await expectCard(reconnect)
  assert.equal(await bursts(), 1)
  pass('提醒接口中断后，重连时只恢复事实，不把中断期间的风险当成新到达')
  await page.setViewportSize({ width: 390, height: 640 })
  const phone = sample('短屏样例', 'risk', true)
  await refresh(phone)
  const badge = page.locator('[data-huohuo-reminder="collapsed"][data-reminder-level=risk]')
  await badge.waitFor({ timeout: 3500 })
  assert.match(await badge.innerText(), /紧急风险/)
  await page.setViewportSize({ width: 320, height: 568 })
  await sleep(220)
  assert.ok(
    await badge.evaluate((el) => el.parentElement.scrollWidth <= el.parentElement.clientWidth),
  )
  await shot('compact-badge')
  await page.setViewportSize({ width: 390, height: 640 })
  await sleep(220)
  await shot('mobile-badge')
  await badge.click()
  await expectCard(phone)
  await sleep(350)
  const short = await current.boundingBox()
  assert.ok(short.x >= 0 && short.x + short.width <= 390 && short.y + short.height <= 640)
  assert.ok(await current.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const header = await page.locator('[data-huohuo-conversation] header').first().boundingBox()
  const spirit = await page.locator(actor).boundingBox()
  assert.ok(spirit.y >= header.y + header.height - 1)
  assert.equal(await bursts(), 1)
  await shot('mobile-risk')
  pass('窄短屏优先显示带级别的角标，手动展开无横向溢出、不补播')
  await refresh()
  await current.waitFor({ state: 'hidden' })
  await page.setViewportSize(desktop)
  await page.locator('[data-huohuo-conversation] h1').click()
  const before = sample('新线索', 'clue')
  await refresh(before)
  await expectCard(before)
  const opened = page.waitForEvent('popup')
  await page.evaluate(() => {
    window.open(location.href, '_blank')
  })
  const other = await opened
  await other.locator('[data-huohuo-entry=ready]').waitFor()
  const first = sample('并发一', 'risk', true),
    second = sample('并发二', 'risk', true)
  await page.bringToFront()
  await refresh(before, first, second)
  await expectCard(first)
  await other.evaluate(() => window.dispatchEvent(new Event('huohuo-attention-changed')))
  await sleep(1300)
  assert.equal((await bursts()) + (await bursts(other)), 2)
  assert.equal(await other.locator('[data-huohuo-reminder]:visible').count(), 0)
  assert.match(await current.innerText(), /另有 2 条/)
  await other.close()
  await settle()
  await page.locator('[data-huohuo-reminder="collapsed"]').click()
  await expectCard(second)
  assert.equal(await bursts(), 2)
  pass('两条风险并发合用一次强调，两个真实标签页只有一份提示，剩余风险可展开')
  let release
  const hold = new Promise((resolve) => {
    release = resolve
  })
  await ctx.route('**/huohuo-animated.glb', async (route) => {
    await hold
    await route.abort()
  })
  await page.reload()
  try {
    await expectCard(second)
    assert.equal(
      await page.locator(actor + ' [data-companion-model]').getAttribute('data-companion-model'),
      'loading',
    )
    assert.equal(await bursts(), 0)
    pass('刷新时先看到风险卡片和价格，无需等待模型')
  } finally {
    release()
  }
  await page.locator(actor + ' [data-companion-model=failed]').waitFor({ timeout: 16000 })
  assert.ok(await current.getByRole('button', { name: '查看这次提醒' }).isEnabled())
  assert.equal(await bursts(), 0)
  await shot('fallback')
  pass('刷新不重播，模型加载失败时仍有静态形象、事实和可用入口')
}
