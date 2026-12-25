/** Local DSH and real sidecar. Only the model, source samples and blocked network are controlled. */
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { selectSetting } from './uat-source-controls.mjs'

export async function verifyConversationFeedback(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.port, runtime.api)
  assert.equal(config.provider, 'huohuo-test')
  const { browser, page, enter, errors, button } = await controlBrowser(out, {
    width: 1440,
    height: 900,
  })
  page.setDefaultTimeout(12000)
  const checks = []
  const pass = (name) => {
    checks.push(name)
    console.log('通过', name)
  }
  const shot = (name) => page.screenshot({ path: join(out, name + '.png') })
  const mailbox = async () =>
    (await readFile(join(runtime.instance, 'emails.jsonl'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  async function api(path, body) {
    const token = path.startsWith('/worker/') ? config.worker_token : config.user_token
    const response = await fetch('http://127.0.0.1:' + config.port + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    assert.ok(response.ok, path + ' ' + response.status)
    return response.json()
  }
  async function waitForPending(body) {
    for (let i = 0; i < 50; i++) {
      const rows = (await api('/notifications/attention')).items.filter((row) => row.session_id)
      if (body ? rows.length === 1 && rows[0].body.includes(body) : rows.length === 0)
        return rows[0]
      await delay(100)
    }
    throw new Error('未同步待回答事项 ' + (body || '已答完'))
  }
  const home = page.locator('[data-huohuo-arrival]')
  const choose = home.getByRole('button', { name: '选择资料源' })
  const dialog = page.locator('dialog[open]').last()
  const action = (name) => dialog.getByRole('button', { name, exact: true }).click()
  const editor = page.locator('[contenteditable=true]:visible').first()
  const question = page.locator('[data-question-key] > section')
  const badge = page.locator('[data-huohuo-reminder="collapsed"]')
  const reminder = page.locator('aside[data-huohuo-reminder]')
  const commits = []
  page.on('request', (req) => {
    if (
      req.url().endsWith('/data-plane-command') &&
      req.postDataJSON()?.command?.action === 'commit'
    )
      commits.push(1)
  })
  const transport = Promise.withResolvers()
  await page.exposeFunction('waitForFixtureImage', () => transport.promise)
  try {
    await api('/notifications/config', {
      expected_revision: 0,
      enabled: true,
      channels: ['app', 'email'],
      timezone: 'Asia/Shanghai',
      quiet_hours: null,
      external: {
        email: {
          host: 'smtp.example.invalid',
          port: 587,
          sender: 'test@example.invalid',
          destination: 'fixture@example.invalid',
        },
      },
    })
    await enter()
    await choose.waitFor()
    await home.getByRole('button', { name: /查看委托/ }).waitFor()
    await shot('arrival')
    await page.route('**/api/huohuo/mandate-summaries', (route) =>
      route.fulfill({ status: 503, json: {} }),
    )
    await page.reload()
    await page.locator('#huohuo-boot').waitFor({ state: 'hidden' })
    await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
    const retry = home.getByRole('button', { name: '再试一次' })
    await retry.waitFor()
    await page.unroute('**/api/huohuo/mandate-summaries')
    await retry.click()
    await choose.waitFor()
    pass('首页读取失败可重试，缺少来源的委托有选择入口和查看入口')
    await page.setViewportSize({ width: 390, height: 844 })
    await choose.click()
    await dialog.getByText('合成到价提醒', { exact: true }).first().waitFor()
    const primary = dialog.getByRole('combobox', { name: '主用', exact: true })
    await primary.first().waitFor()
    assert.equal(await primary.count(), 2)
    await selectSetting(primary.first(), /聊天账户 · 新浪/)
    await action('取消')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(commits.length, 0)
    await page.setViewportSize({ width: 1440, height: 900 })
    await choose.click()
    await primary.first().waitFor()
    async function bindPrimary(name) {
      await selectSetting(primary.first(), new RegExp(name + ' · 新浪'))
      await selectSetting(primary.last(), new RegExp(name))
      await action('核对约定')
      await action('确认保存约定')
      await dialog.getByText('已保存来源约定', { exact: true }).first().waitFor()
      await action('完成')
    }
    await bindPrimary('主用甲')
    await choose.waitFor({ state: 'hidden' })
    assert.equal(commits.length, 1)
    await page.reload()
    await home.locator('h2').filter({ hasNotText: '资料源待绑定' }).waitFor()
    await home.getByRole('button').first().waitFor()
    assert.equal(await choose.count(), 0)
    const agreement = async () => (await api('/mandates/summaries')).items[0].source_agreement
    const saved = await agreement()
    assert.equal(saved.version, 1)
    assert.equal(saved.status, 'ready')
    pass('选择面板直达目标委托，取消未提交，核对保存一次后首页和刷新均已更新')

    await button('添加引用或资料').click()
    const file = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: /添加资料/ }).click()
    await (
      await file
    ).setFiles({
      name: '自选.png',
      mimeType: 'image/png',
      buffer: await readFile('product/ui/assets/brand.png'),
    })
    await editor.fill('对话提醒回放，附图更新自选')
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function (file) {
        if (file.name !== '自选.png') return read.call(this, file)
        FileReader.prototype.readAsDataURL = read
        setTimeout(() => this.dispatchEvent(new ProgressEvent('error')), 250)
      }
    })
    await button('发送消息').click()
    await page.locator('[data-huohuo-progress="sending"]').waitFor({ timeout: 3000 })
    await page.locator('[data-huohuo-progress]').waitFor({ state: 'hidden' })
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[contenteditable=true]')].some((el) =>
        el.textContent.includes('附图更新自选'),
      ),
    )
    await home.waitFor()
    await shot('failed-send')
    pass('附件读取失败后退出发送状态并恢复草稿')
    await page.evaluate(() => {
      const read = FileReader.prototype.readAsDataURL
      FileReader.prototype.readAsDataURL = function (file) {
        if (file.name !== '自选.png') return read.call(this, file)
        FileReader.prototype.readAsDataURL = read
        window.waitForFixtureImage().then(() => read.call(this, file))
      }
    })
    await button('发送消息').click()
    await page.locator('[data-huohuo-progress="sending"]').waitFor({ timeout: 4000 })
    await page.locator('[data-arrival="false"]').waitFor()
    assert.equal(await home.count(), 0)
    await shot('sending')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('[data-huohuo-progress="sending"]').waitFor()
    await shot('sending-narrow')
    assert.equal(await question.count(), 0)
    assert.ok(await page.locator('[data-huohuo-progress="sending"]').isVisible())
    await waitForPending()
    await page.setViewportSize({ width: 1440, height: 900 })
    transport.resolve()
    await question.waitFor()
    pass('附图首发在服务端接收前已离开首页，发送反馈可见，随后收到原生提问')

    const prompts = ['怎样更新自选？', '确认自选变更？']
    for (const body of prompts) {
      await question.getByText(body, { exact: true }).waitFor()
      const item = await waitForPending(body)
      await api('/worker/notifications/tick', {})
      await badge.click()
      await reminder.getByText(body, { exact: true }).waitFor()
      const feed = await api('/notifications/in-app')
      assert.equal(feed.items[0].interaction_id, item.interaction_id)
      // Make the browser receive the previous snapshot once more even after DSH settles.
      await page.route('**/api/huohuo/app-notifications', (route) => route.fulfill({ json: feed }))
      await question.getByRole('radio', { name: '保留原有自选', exact: true }).click()
      await question.getByRole('button', { name: /提交/ }).click()
      await question.getByText(body, { exact: true }).waitFor({ state: 'hidden' })
      await reminder.waitFor({ state: 'hidden', timeout: 700 })
      await page.evaluate(() => window.dispatchEvent(new Event('huohuo-attention-changed')))
      await delay(450)
      assert.equal(await reminder.count(), 0)
      assert.equal(await badge.count(), 0)
      await page.unroute('**/api/huohuo/app-notifications')
      pass('回答后立即移除原提示，迟到的旧快照未使它重现 · ' + body)
    }
    await page
      .getByText(/已收到两次回答/)
      .last()
      .waitFor()
    await waitForPending()
    assert.deepEqual((await api('/notifications/in-app')).items, [])
    await shot('answered')
    await page.reload()
    await editor.waitFor()
    await page.waitForResponse('**/api/huohuo/app-notifications')
    assert.equal(await page.locator('[data-huohuo-reminder]').count(), 0)
    await api('/worker/notifications/tick', {})
    assert.deepEqual(await mailbox(), [])
    pass('两题均已结束，服务端无待答或弹窗，刷新后未复现，受控邮箱没有邮件')

    await editor.fill('约定回放，修改到价提醒')
    await editor.press('Enter')
    const confirmation = '确认保存「合成到价提醒」第 2 版来源约定'
    await question.getByText(new RegExp(confirmation)).first().waitFor()
    await waitForPending(confirmation)
    await api('/worker/notifications/tick', {})
    await badge.click()
    await reminder.getByText(new RegExp(confirmation)).waitFor()
    await question.getByRole('radio', { name: '确认执行', exact: true }).click()
    await question.getByRole('button', { name: /提交/ }).click()
    await reminder.waitFor({ state: 'hidden', timeout: 1000 })
    await page
      .getByText(/已收到约定回执第 2 版/)
      .last()
      .waitFor()
    await waitForPending()
    const changed = await agreement()
    assert.equal(changed.key, saved.key)
    assert.equal(changed.version, 2)
    assert.equal(changed.status, 'ready')
    assert.deepEqual(await mailbox(), [])
    pass('聊天工具确认后同一委托的约定升至第二版，业务确认提示消失且没有邮件')
    const connection = (await api('/data-plane/providers')).connections.find(
      (row) => row.display_name === '聊天账户',
    )
    await api('/data-plane/connections', {
      action: 'update',
      enabled: false,
      request_id: crypto.randomUUID(),
      connection_id: connection.connection_id,
      expected_revision: connection.revision,
    })
    assert.equal((await agreement()).status, 'blocked')
    await button('新对话').first().click()
    const replace = home.getByRole('button', { name: '更换资料源' })
    await replace.click()
    await bindPrimary('备用乙')
    await replace.waitFor({ state: 'hidden' })
    const repaired = await agreement()
    assert.equal(repaired.key, saved.key)
    assert.equal(repaired.version, 3)
    assert.equal(repaired.status, 'ready')
    pass('原连接不可用后，从首页更换来源，当前委托恢复为可用状态')
    if (process.argv.includes('--wait-for-email')) {
      await editor.fill('对话提醒回放，离开页面')
      await editor.press('Enter')
      await question.waitFor()
      const pending = await waitForPending(prompts[0])
      await api('/worker/notifications/tick', {})
      await page.goto('about:blank')
      // A timed question stays answerable while the model moves on to its next question.
      const due = pending.created_at * 1000 + 300000
      while (Date.now() < due) {
        assert.deepEqual(await mailbox(), [])
        await delay(Math.min(10000, due - Date.now()))
        const rows = (await api('/notifications/attention')).items.filter(
          (row) => row.session_id === pending.session_id,
        )
        assert.equal(rows.length, 2)
        assert.ok(rows.some((row) => row.id === pending.id))
        assert.ok(rows.every((row) => row.source_available))
        if (Date.now() < due - 1000) await api('/worker/notifications/tick', {})
      }
      await api('/worker/notifications/tick', {})
      await api('/worker/notifications/tick', {})
      const messages = await mailbox()
      assert.equal(messages.length, 1)
      for (const prompt of prompts) assert.ok(messages[0].body.includes(prompt))
      pass('离开页面后真实等待 5 分钟，两道未答题经连续两次调度仅捕获一封汇总邮件')
    }
    assert.deepEqual(errors, [])
    await writeFile(
      join(out, 'feedback-report.json'),
      JSON.stringify({ status: 'passed', checks }, null, 2),
    )
  } catch (error) {
    await shot('failed').catch(() => {})
    throw error
  } finally {
    transport.resolve()
    await browser.close()
  }
}
