// 由 --bark-uat 装配。使用真实 DSH、通知 API、SQLite 和 Bark 加密，在 HTTP 请求前截断。
import assert from 'node:assert/strict'
import { createDecipheriv } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

const fixture = {
  server_url: 'https://bark.example.org/prefix',
  device_key: 'synthetic-private-device',
  auth_username: 'synthetic-private-user',
  auth_password: 'synthetic-private-pass',
  encryption_key: 'synthetic-encryption-key-1234567',
}

function redacted(value) {
  for (const secret of Object.values(fixture)) assert.ok(!JSON.stringify(value).includes(secret))
}

function checkEncrypted(request) {
  assert.equal(request.server, 'custom')
  assert.equal(request.auth, 'basic')
  assert.deepEqual(request.fields, ['ciphertext', 'device_key', 'iv'])
  assert.equal(request.iv.length, 12)
  const data = Buffer.from(request.ciphertext, 'base64')
  const decrypt = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(fixture.encryption_key),
    Buffer.from(request.iv),
  )
  decrypt.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([decrypt.update(data.subarray(0, -16)), decrypt.final()])
  assert.deepEqual(JSON.parse(plain.toString()), {
    title: '火火 · 测试提醒',
    body: '这是一条测试提醒，用于核对通知渠道。',
  })
}

export async function verifyBark(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const proof = join(runtime.workspace, 'notification-transport-proof.jsonl')
  const control = join(runtime.workspace, 'notification-test-control.json')
  const sends = async () => (await readFile(proof, 'utf8')).split('\n').filter(Boolean).length
  const { page, browser, enter, button, errors, origin } = await controlBrowser(out, {
    width: 1440,
    height: 900,
  })
  const dialog = page.locator('dialog[open]').last()
  const card = page.getByRole('article', { name: 'Bark' })
  const key = page.locator('#hh-bark-key')
  const deviceKey = 'synthetic-bark-fixture'
  const test = button('测试Bark提醒')
  const configure = () => button('配置Bark').click()
  const toggle = (name) => dialog.getByRole('switch', { name, exact: true })
  const input = (name) => dialog.locator('#hh-bark-' + (name === 'device_key' ? 'key' : name))
  const choose = async (name, option) => {
    await dialog.getByRole('combobox', { name }).click()
    await dialog.getByRole('option', { name: option, exact: true }).click()
  }
  const revisit = async () => {
    await page.reload()
    if (page.viewportSize().width < 1100) await button('打开菜单').click()
    await button('提醒方式').click()
    await card.waitFor()
  }
  const close = async (name) => {
    await dialog.getByRole('button', { name, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const settings = async () => {
    const response = await page.request.get(origin + '/api/huohuo/notification-config')
    assert.equal(response.status(), 200)
    const config = await response.json()
    assert.ok(!JSON.stringify(config).includes(deviceKey))
    redacted(config)
    return config
  }
  page.setDefaultTimeout(15000)
  try {
    await enter()
    await button('提醒方式').click()
    await card.waitFor()
    assert.ok(await test.isDisabled())
    for (const [name, id] of [
      ['企业微信', 'wecom'],
      ['Server 酱', 'serverchan'],
    ]) {
      await button('配置' + name).click()
      await dialog.locator('#hh-' + id + '-key[type=password]').waitFor()
      await close('取消')
    }
    await configure()
    await toggle('启用Bark提醒').click()
    assert.ok(await button('保存设置').isDisabled())
    await key.fill('https://other.invalid/example')
    assert.ok(await button('保存设置').isDisabled())
    assert.equal(await button('提取密钥').count(), 0)
    await key.fill('https://api.day.app/' + deviceKey + '/示例?url=discard')
    await button('提取密钥').click()
    assert.equal(await key.getAttribute('type'), 'password')
    assert.equal(await key.inputValue(), deviceKey)
    await close('保存设置')
    assert.ok(await test.isDisabled())
    await page.getByRole('switch', { name: '切换提醒总开关' }).click()
    await card.getByText('配置就绪，可发送测试').waitFor()
    await revisit()
    await card.getByText('设备密钥已保存').waitFor()
    assert.deepEqual((await settings()).channels, ['app', 'bark'])
    await page.screenshot({ path: join(out, 'channels.png') })
    console.log('通过 认证首进、表单校验、提取、脱敏、总开关和刷新')

    await test.click()
    await dialog.getByText(/已保存的 Bark 设备/).waitFor()
    await close('取消')
    await assert.rejects(readFile(proof), { code: 'ENOENT' })
    for (const unknown of [false, true]) {
      await writeFile(control, JSON.stringify({ unknown }))
      await test.click()
      await button('确认发送一条测试提醒').click()
      await dialog.getByText(unknown ? /禁止自动重发/ : /送达与已读尚未确认/).waitFor()
      await button('核对测试结果').click()
      await close('完成')
      assert.equal(await sends(), unknown ? 2 : 1)
    }
    await revisit()
    await page.getByText('测试提醒记录 · 3 条').click()
    await page.getByText(/Bark · 发送结果未知/).waitFor()
    assert.equal(await sends(), 2)
    console.log('通过 取消零发送、受理与未知分开、核对和刷新不重发')

    await configure()
    await button('自建服务器').click()
    assert.ok(await button('保存设置').isDisabled())
    await input('server_url').fill('https://127.0.0.1')
    await dialog.getByText(/请填写自建 Bark 的公网/).waitFor()
    await input('server_url').fill(fixture.server_url)
    await key.fill('https://api.day.app/' + deviceKey)
    assert.equal(await button('提取密钥').count(), 0)
    await key.fill(fixture.server_url + '/' + fixture.device_key + '/示例')
    await button('提取密钥').click()
    assert.equal(await key.inputValue(), fixture.device_key)
    await toggle('访问认证').click()
    await input('auth_username').fill(fixture.auth_username)
    assert.ok(await button('保存设置').isDisabled())
    await input('auth_password').fill(fixture.auth_password)
    await toggle('推送加密').click()
    await choose('加密算法', 'AES-192')
    await choose('加密模式', 'CBC')
    await input('encryption_key').fill('x'.repeat(23))
    await dialog.getByText(/加密密钥需为 24/).waitFor()
    assert.ok(await button('保存设置').isDisabled())
    await input('encryption_key').fill('x'.repeat(24))
    assert.ok(await button('保存设置').isEnabled())
    await choose('加密算法', 'AES-256')
    await choose('加密模式', 'GCM（推荐）')
    assert.equal(await input('encryption_key').inputValue(), '')
    await input('encryption_key').fill(fixture.encryption_key)
    await close('保存设置')
    await revisit()
    await card.getByText(/自建服务 · AES-256-GCM/).waitFor()
    const saved = (await settings()).external.bark
    assert.equal(saved.server, 'custom')
    assert.equal(saved.encryption, 'aes-256-gcm')
    assert.equal(saved.auth, 'basic')
    await configure()
    for (const name of Object.keys(fixture)) {
      assert.equal(saved.secret_saved[name], true)
      assert.equal(await input(name).getAttribute('type'), 'password')
      assert.equal(await input(name).inputValue(), '')
    }
    assert.ok(await button('保存设置').isDisabled())
    await page.screenshot({ path: join(out, 'bark-custom.png') })
    await input('encryption_key').scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(out, 'bark-encrypted.png') })
    await button('官方服务').click()
    assert.ok(await button('保存设置').isDisabled())
    assert.equal(await input('auth_password').count(), 0)
    await button('自建服务器').click()
    assert.equal(await toggle('访问认证').getAttribute('aria-checked'), 'true')
    assert.ok(await button('保存设置').isDisabled())
    await input('server_url').fill('https://another.example.org')
    assert.ok(await button('保存设置').isDisabled())
    await key.fill('another-device')
    await dialog.getByText(/请填写访问用户名/).waitFor()
    assert.ok(await button('保存设置').isDisabled())
    await close('取消')
    assert.equal(await sends(), 2)
    for (const auth_failed of [true, false]) {
      await writeFile(control, JSON.stringify({ auth_failed }))
      await test.click()
      await dialog.getByText(/自建服务 · AES-256-GCM 加密/).waitFor()
      await button('确认发送一条测试提醒').click()
      await dialog.getByText(auth_failed ? /访问认证失败/ : /送达与已读尚未确认/).waitFor()
      if (!auth_failed) await dialog.getByText(/请在 iPhone 上核对解密后的测试文案/).waitFor()
      redacted(await dialog.innerText())
      await close('完成')
    }
    const records = (await readFile(proof, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(records.length, 4)
    redacted(records)
    checkEncrypted(records[2])
    checkEncrypted(records[3])
    assert.notEqual(records[2].iv, records[3].iv)
    console.log('通过 自建服务器、访问认证、加密校验、刷新脱敏、失败反馈和独立解密')

    await button('新对话').first().click()
    await stockListControls(page, button).send('回放 B03')
    const question = page.locator('[data-question-key] > section')
    const confirm = question.getByRole('radio', { name: '确认执行', exact: true })
    await confirm.waitFor()
    assert.match(await question.innerText(), /应用内、Bark/)
    assert.ok(!(await question.innerText()).includes(deviceKey))
    redacted(await question.innerText())
    await confirm.click()
    await page.keyboard.press('Enter')
    await page
      .getByText(/B03 合成回放完成/)
      .last()
      .waitFor()
    await button('提醒方式').click()
    await card.getByText('已配置 · 未启用').waitFor()
    assert.deepEqual((await settings()).channels, ['app'])
    console.log('通过 受控聊天读取已保存渠道、原生确认停用、页面回读')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await configure()
    assert.equal(await key.inputValue(), '')
    await input('encryption_key').scrollIntoViewIfNeeded()
    assert.ok(
      await dialog
        .locator('[data-detail-body]')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    )
    await page.screenshot({ path: join(out, 'bark-encrypted-narrow.png') })
    await toggle('推送加密').click()
    await dialog.getByText(/保存后将删除加密密钥/).waitFor()
    await toggle('推送加密').click()
    assert.ok(await button('保存设置').isDisabled())
    await button('官方服务').click()
    await key.fill(deviceKey)
    assert.ok(await button('保存设置').isDisabled())
    await input('encryption_key').fill('z'.repeat(32))
    await close('保存设置')
    await revisit()
    await card.getByText('官方服务 · AES-256-GCM').waitFor()
    assert.deepEqual((await settings()).external.bark, {
      configured: true,
      encryption: 'aes-256-gcm',
      secret_saved: { device_key: true, encryption_key: true },
    })
    await configure()
    assert.equal(await button('官方服务').getAttribute('aria-pressed'), 'true')
    assert.equal(await toggle('访问认证').count(), 0)
    assert.equal(await input('encryption_key').inputValue(), '')
    assert.equal(await sends(), 4)
    console.log('通过 自建切回官方后保存并刷新，移除访问凭据，保留加密模式')
    await dialog.getByText('清除已保存配置').click()
    await dialog.getByRole('checkbox').check()
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.screenshot({ path: join(out, 'bark-narrow.png') })
    await close('确认清除并停用')
    await revisit()
    await card.getByText('尚未配置设备密钥').waitFor()
    assert.equal((await settings()).external.bark.configured, false)
    assert.equal(await sends(), 4)
    assert.deepEqual(errors, [])
    console.log('通过 窄屏清除、刷新和回执持久性')
  } finally {
    await browser.close()
  }
}
