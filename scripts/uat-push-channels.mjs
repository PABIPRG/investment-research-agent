// 仅由 --channels-uat 启动。使用全新的 DSH 会话和业务库，外发全部由合成适配器截获。
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

const channels = [
  ['wxpusher', 'WxPusher', { key: 'SPT_syntheticPush' }],
  [
    'feishu',
    '飞书',
    {
      webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/synthetic-feishu',
      secret: 'syntheticFeishuSecret',
    },
  ],
  ['telegram', 'Telegram Bot', { bot_token: '123456:synthetic-Telegram', chat_id: '-10012345678' }],
  [
    'webhook',
    '通用 Webhook',
    { url: 'https://hooks.example.org/send?key=synthetic', token: 'syntheticReceiverToken' },
  ],
  ['pushplus', 'PushPlus', { key: 'syntheticPushPlus' }],
  [
    'ntfy',
    'ntfy',
    {
      topic: 'synthetic-topic',
      server_url: 'https://notify.example.org/prefix',
      token: 'syntheticNtfyToken',
    },
  ],
  ['pushover', 'Pushover', { user_key: 'U'.repeat(30), app_token: 'A'.repeat(30) }],
  ['gotify', 'Gotify', { server_url: 'https://gotify.example.org', token: 'syntheticGotifyToken' }],
  [
    'dingtalk',
    '钉钉',
    {
      webhook: 'https://oapi.dingtalk.com/robot/send?access_token=synthetic-dingtalk',
      secret: 'syntheticDingSecret',
    },
  ],
]
const privateValues = channels.flatMap(([, , values]) => Object.values(values))
function redacted(value) {
  const text = JSON.stringify(value)
  assert.ok(
    privateValues.every((secret) => !text.includes(secret)),
    '安全表单之外不可回显接收地址或凭据',
  )
}

export async function verifyChannels(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const proof = join(runtime.workspace, 'notification-transport-proof.jsonl')
  const control = join(runtime.workspace, 'notification-test-control.json')
  const sent = async () =>
    (await readFile(proof, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).channel)
  const { page, browser, button, enter, origin, errors } = await controlBrowser(out, {
    width: 1440,
    height: 980,
  })
  const dialog = page.locator('dialog[open]').last()
  const card = (name) => page.getByRole('article', { name, exact: true })
  const list = page.getByRole('region', { name: '联系渠道' }).getByRole('article')
  const master = page.getByRole('switch', { name: '切换提醒总开关' })
  const checkLights = async (names, state) => {
    const rows = await list.evaluateAll((items) =>
      items.map((item) => ({
        name: item.getAttribute('aria-label'),
        light: item.querySelector('[data-light]')?.getAttribute('data-light'),
      })),
    )
    assert.deepEqual(
      rows.slice(0, names.length).map((row) => row.name),
      names,
    )
    assert.ok(rows.slice(0, names.length).every((row) => row.light === state))
    assert.ok(rows.slice(names.length).every((row) => !row.light))
    const style = await list
      .first()
      .locator('[data-light]')
      .evaluate((light) => {
        const css = getComputedStyle(light)
        return {
          fill: css.backgroundColor,
          border: css.borderWidth,
          width: light.offsetWidth,
          height: light.offsetHeight,
          shape: css.getPropertyValue('corner-shape'),
        }
      })
    assert.ok(style.width >= 8)
    assert.equal(style.width, style.height)
    if (style.shape) assert.equal(style.shape, 'round')
    assert.equal(style.fill === 'rgba(0, 0, 0, 0)', state === 'paused')
    if (state === 'paused') assert.ok(parseFloat(style.border) > 0)
  }
  const expected = []
  const open = async (name) => {
    await button('配置' + name).click()
    await dialog.waitFor()
  }
  const close = async (name) => {
    await dialog.getByRole('button', { name, exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  const read = async (path) => {
    const response = await page.request.get(origin + '/api/huohuo/' + path)
    assert.equal(response.status(), 200)
    const body = await response.json()
    redacted(body)
    return body
  }
  const revisit = async () => {
    await page.reload()
    if (page.viewportSize().width < 1100) await button('打开菜单').click()
    await button('提醒方式').click()
    await card('WxPusher').waitFor()
  }
  const test = async (key, name, mode, pattern) => {
    await writeFile(control, JSON.stringify(mode))
    await button('测试' + name + '提醒').click()
    await button('确认发送一条测试提醒').click()
    await dialog.getByText(pattern).waitFor()
    await button('核对测试结果').click()
    redacted(await dialog.innerText())
    await close('完成')
    expected.push(key)
    assert.deepEqual(await sent(), expected)
  }
  const chat = async (id, pattern, complete) => {
    await button('新对话').first().click()
    await stockListControls(page, button).send('回放 ' + id)
    const question = page.locator('[data-question-key] > section')
    const confirm = question.getByRole('radio', { name: '确认执行', exact: true })
    await confirm.waitFor()
    const text = await question.innerText()
    redacted(text)
    assert.match(text, pattern)
    await confirm.click()
    await page.keyboard.press('Enter')
    await page.getByText(complete).last().waitFor()
    await button('提醒方式').click()
    await card('WxPusher').waitFor()
  }
  const verifyFilterPosition = async () => {
    const filters = page.getByRole('group', { name: '筛选提醒渠道' })
    const chipFor = (name) => filters.getByRole('button', { name, exact: true })
    const settle = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      )
    const atTop = async () => {
      await filters.evaluate((bar) => {
        bar.closest('main').scrollTop = 0
      })
      await settle()
      return filters.evaluate((bar) => bar.closest('main').scrollHeight)
    }
    await atTop()
    await chipFor('已启用').click()
    const naturalHeight = await atTop()
    await chipFor('全部').click()
    await filters.evaluate((bar) => {
      const panel = bar.closest('main')
      panel.scrollTop += bar.getBoundingClientRect().top - panel.getBoundingClientRect().top - 48
    })
    const position = async (locator) =>
      locator.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect()
        return { x: x + width / 2, y: y + height / 2, scroll: el.closest('main').scrollTop }
      })
    assert.ok((await position(filters)).scroll > 0)
    for (const [filter, count] of [
      ['已启用', 1],
      ['个人推送', 5],
      ['聊天机器人', 4],
      ['自定义服务', 3],
      ['常规', 3],
      ['全部', 15],
    ]) {
      const chip = chipFor(filter)
      const before = await position(chip)
      await page.mouse.click(before.x, before.y)
      assert.equal(await list.count(), count)
      await settle()
      const after = await position(chip)
      assert.deepEqual(after, before, filter + '筛选位置变化 ' + JSON.stringify({ before, after }))
      assert.ok(
        await chip.evaluate(
          (el, point) => el.contains(document.elementFromPoint(point.x, point.y)),
          before,
        ),
      )
      if (filter === '已启用') {
        await open('应用内')
        await close('取消')
        assert.deepEqual(await position(chip), before)
      }
    }
    await chipFor('已启用').click()
    assert.equal(await atTop(), naturalHeight, '回到页顶后应恢复列表的自然高度')
    await chipFor('全部').click()
  }
  page.setDefaultTimeout(20000)
  try {
    await enter()
    await button('提醒方式').click()
    await card('WxPusher').waitFor()
    assert.equal(await list.count(), 15)
    await verifyFilterPosition()
    await page.setViewportSize({ width: 390, height: 844 })
    await verifyFilterPosition()
    await page.setViewportSize({ width: 1440, height: 980 })
    console.log('通过 桌面和窄屏切换六类筛选及取消配置时鼠标位置不变，回顶恢复自然高度')
    for (const [key, name, values] of channels) {
      await open(name)
      await dialog.getByRole('switch').click()
      assert.ok(await button('保存设置').isDisabled())
      if (key === 'webhook') {
        await dialog
          .locator('#hh-webhook-url')
          .fill('https://hooks.example.org/' + 'a'.repeat(1100))
        await dialog.getByText(/长度和格式/).waitFor()
        assert.ok(await button('保存设置').isDisabled())
        await dialog.locator('#hh-webhook-url').fill('http://127.0.0.1/blocked')
        assert.ok(await button('保存设置').isDisabled())
        await dialog.getByText(/公网 HTTPS 接收地址/).waitFor()
      }
      for (const [field, value] of Object.entries(values)) {
        const input = dialog.locator('#hh-' + key + '-' + field)
        assert.equal(await input.getAttribute('type'), 'password')
        await input.fill(value)
      }
      await close('保存设置')
      assert.ok(await button('测试' + name + '提醒').isDisabled())
      await card(name).getByText('凭据已保存').waitFor()
    }
    assert.deepEqual((await read('notification-config')).channels, [
      'app',
      ...channels.map((r) => r[0]),
    ])
    const selected = [
      '应用内',
      'WxPusher',
      'PushPlus',
      'Pushover',
      '飞书',
      'Telegram Bot',
      '钉钉',
      '通用 Webhook',
      'ntfy',
      'Gotify',
    ]
    await checkLights(selected, 'paused')
    await master.click()
    await card('WxPusher').getByText('配置就绪，可发送测试').waitFor()
    await checkLights(selected, 'on')
    await revisit()
    await checkLights(selected, 'on')
    await button('个人推送').click()
    await checkLights(['WxPusher', 'PushPlus', 'Pushover'], 'on')
    await page.screenshot({ path: join(out, 'personal-lights.png') })
    await button('已启用').click()
    assert.equal(await list.count(), 10)
    await page.setViewportSize({ width: 1440, height: 1380 })
    await page.screenshot({ path: join(out, 'channels.png'), fullPage: true })
    await button('全部').click()
    await page.setViewportSize({ width: 1440, height: 1780 })
    await page.screenshot({ path: join(out, 'all-channels.png'), fullPage: true })
    await page.setViewportSize({ width: 1440, height: 980 })
    await button('测试通用 Webhook提醒').click()
    await dialog.getByText(/已保存的 Webhook 接收端/).waitFor()
    await close('取消')
    await assert.rejects(readFile(proof), { code: 'ENOENT' })
    console.log('通过 15 个渠道筛选、九项配置、HTTPS 校验、脱敏、总开关和取消零发送')
    for (const [key, name] of channels) await test(key, name, {}, /送达与已读尚未确认/)
    await test('feishu', '飞书', { reject: true }, /推送请求被拒绝/)
    await test('gotify', 'Gotify', { unknown: true }, /禁止自动重发/)
    await writeFile(control, '{}')
    await revisit()
    await page.getByText('测试提醒记录 · 12 条').click()
    await page.getByText(/Gotify · 发送结果未知/).waitFor()
    await page.getByText(/飞书 · 发送失败/).waitFor()
    assert.deepEqual(await sent(), expected)
    console.log('通过 九个渠道分别受理、明确拒绝、发送未知、历史核对和刷新不重发')
    await chat('B18', /Telegram Bot/, /B18 合成测试已受理/)
    expected.push('telegram')
    assert.deepEqual(await sent(), expected)
    await chat(
      'B03',
      /WxPusher、飞书、Telegram Bot、通用 Webhook、PushPlus、ntfy、Pushover、Gotify、钉钉/,
      /B03 合成回放完成/,
    )
    assert.deepEqual((await read('notification-config')).channels, ['app'])
    await card('通用 Webhook').getByText('已配置 · 未启用').waitFor()
    console.log('通过 聊天原生确认 Telegram 测试、读取回执和停用全部外部渠道，页面回读')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await button('自定义服务').click()
    await page.screenshot({ path: join(out, 'custom-narrow.png') })
    await button('全部').click()
    for (const name of ['钉钉', '应用内']) {
      await open(name)
      await dialog.getByRole('switch').click()
      await close('保存设置')
    }
    assert.deepEqual((await read('notification-config')).channels, ['dingtalk'])
    await checkLights(['钉钉'], 'paused')
    assert.deepEqual(
      await page.getByRole('group', { name: '筛选提醒渠道' }).getByRole('button').allTextContents(),
      ['全部', '已启用', '常规', '个人推送', '聊天机器人', '自定义服务'],
    )
    await revisit()
    await checkLights(['钉钉'], 'paused')
    await page.screenshot({ path: join(out, 'paused-narrow.png') })
    await master.click()
    await card('钉钉').getByText('配置就绪，可发送测试').waitFor()
    await checkLights(['钉钉'], 'on')
    await page.getByRole('region', { name: '联系渠道' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: join(out, 'lights-narrow.png') })
    await page.setViewportSize({ width: 320, height: 568 })
    await checkLights(['钉钉'], 'on')
    assert.ok(
      await list.evaluateAll((items) =>
        items.every((item) => item.scrollWidth <= item.clientWidth + 1),
      ),
    )
    await page.setViewportSize({ width: 390, height: 844 })
    console.log('通过 渠道置顶、分类顺序、刷新、明暗主题和总开关的实心与空心状态灯')
    for (const [key, name, values] of channels) {
      await open(name)
      for (const field of Object.keys(values))
        assert.equal(await dialog.locator('#hh-' + key + '-' + field).inputValue(), '')
      if (key === 'ntfy') {
        await dialog.locator('#hh-ntfy-server_url').fill('https://new.example.org')
        await dialog.getByText(/更换地址需重新填写/).waitFor()
        assert.ok(await button('保存设置').isDisabled())
        await dialog.locator('#hh-ntfy-server_url').fill('')
        await page.screenshot({ path: join(out, 'ntfy-narrow.png') })
      }
      await dialog.getByText('清除已保存配置').click()
      await dialog.getByRole('checkbox').check()
      if (key === 'dingtalk') await dialog.getByText(/清除后将改用应用内提醒/).waitFor()
      assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await close('确认清除并停用')
    }
    await revisit()
    const saved = await read('notification-config')
    assert.deepEqual(saved.channels, ['app'])
    for (const [key] of channels) assert.equal(saved.external[key].configured, false)
    const history = (await read('notification-tests')).items
    assert.equal(history.length, 13)
    assert.equal(history.filter((row) => row.status === 'accepted').length, 10)
    assert.deepEqual(await sent(), expected)
    assert.deepEqual(errors, [])
    console.log('通过 窄屏深色九项回读清除、切换目标保护、清除后保留应用内和 13 条历史持久性')
  } finally {
    await browser.close()
  }
}
