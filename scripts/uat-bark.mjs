// 由 --bark-uat 装配。使用真实 DSH、通知 API 和 SQLite，外发由合成适配器接收。
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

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
    await dialog.getByRole('switch').click()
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

    await button('新对话').first().click()
    await stockListControls(page, button).send('回放 B03')
    const question = page.locator('[data-question-key] > section')
    const confirm = question.getByRole('radio', { name: '确认执行', exact: true })
    await confirm.waitFor()
    assert.match(await question.innerText(), /应用内、Bark/)
    assert.ok(!(await question.innerText()).includes(deviceKey))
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
    await dialog.getByText('清除已保存配置').click()
    await dialog.getByRole('checkbox').check()
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.screenshot({ path: join(out, 'bark-narrow.png') })
    await close('确认清除并停用')
    await revisit()
    await card.getByText('尚未配置设备密钥').waitFor()
    assert.equal((await settings()).external.bark.configured, false)
    assert.equal(await sends(), 2)
    assert.deepEqual(errors, [])
    console.log('通过 窄屏清除、刷新和回执持久性')
  } finally {
    await browser.close()
  }
}
