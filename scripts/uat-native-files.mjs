// Exercise the shipped DSH file tools and the real authenticated chat UI in
// an isolated synthetic smoke profile. Never point this at a user workspace.
import assert from 'node:assert/strict'
import { mkdir, readFile, realpath, writeFile, symlink, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
assert.equal(runtime.model, 'controlled')
assert.equal(runtime.provider, 'synthetic')
// Both runners must prove the target belongs to their own temporary profile.
const plugin = runtime.environment === 'controlled local single-plugin spike'
if (plugin) {
  const spike = resolve(process.env.HUOHUO_SPIKE_ROOT)
  assert.equal(process.env.HUOHUO_SPIKE_MATRIX, '1')
  assert.match(basename(spike), /^huohuo-[\w-]+$/)
  assert.equal(out, join(spike, 'native'))
  assert.equal(runtime.root, spike)
  assert.equal(runtime.instance, join(spike, 'dsh', 'profiles', 'huohuo', 'huohuo-data'))
} else {
  assert.match(basename(runtime.instance), /^skills-[\w-]+$/)
  const base = resolve(process.env.HUOHUO_SMOKE_TMP ?? join(out, 'instances'))
  assert.equal(runtime.instance, join(base, basename(runtime.instance)))
}
const parent = plugin
  ? join(await realpath(runtime.root), 'dsh', 'profiles', 'huohuo', 'huohuo-data')
  : join(await realpath(runtime.instance), 'deepseek-harness')
const root = join(parent, plugin ? 'conversation-workspace' : 'default-workspace')
assert.equal(await realpath(plugin ? root : runtime.workspace), root, '只能写入当前临时工作区')
const outside = join(parent, '外部合成资料.txt')
const again = process.env.HUOHUO_SMOKE_REUSE === '1'
const report = { status: 'not-tested', data: 'synthetic', model: 'controlled', checks: [] }
const pass = (name) => report.checks.push(name)
const { page, browser, enter, button, errors, origin } = await controlBrowser(out, {
  width: 1440,
  height: 920,
})
const card = (name) => page.locator('[data-presented-file]').filter({ hasText: name }).last()
const open = (name) => card(name).locator(':scope > button').click()
const body = page.locator('[data-huohuo-chat-body]')
const visible = async (text) =>
  page.getByText(text, { exact: false }).last().waitFor({ timeout: 15000 })
const shot = (name) =>
  page.screenshot({
    path: join(out, name + '.png'),
    mask: [page.locator('[data-textpreview-path]')],
    maskColor: '#e6e9ed',
  })
const send = async (prompt) => {
  const editor = page.locator('[contenteditable=true]:visible').first()
  await editor.fill(prompt)
  await button('发送消息').click()
}
const download = async (name, path) => {
  const waiting = page.waitForEvent('download', { timeout: 10000 })
  await card(name).getByRole('button', { name: '下载', exact: true }).click()
  const item = await waiting
  assert.equal(item.suggestedFilename(), name)
  const saved = join(out, 'downloads', name)
  await item.saveAs(saved)
  assert.deepEqual(await readFile(saved), await readFile(path))
}
const denied = async (path) => {
  for (const method of ['GET', 'HEAD']) {
    const result = await page
      .context()
      .request.fetch(origin + '/api/file?' + new URLSearchParams({ path }), { method })
    assert.ok([403, 404].includes(result.status()), '裸路径不应返回文件内容 ' + result.status())
  }
}
const previewHtml = async () => {
  await page.locator('iframe[data-html-preview]').last().waitFor({ timeout: 12000 })
  const frame = page.frameLocator('iframe[data-html-preview]').last()
  await frame.getByText('开票确认是否晚于签收', { exact: false }).waitFor({ timeout: 10000 })
}
page.setDefaultTimeout(12000)
try {
  await enter()
  pass('认证链接进入首页并刷新')
  await mkdir(join(out, 'downloads'), { recursive: true })
  if (!again) {
    await writeFile(outside, '外部示例内容', { flag: 'wx' })
    await writeFile(join(root, '未读取的原稿.txt'), '原稿内容', { flag: 'wx' })
    await writeFile(join(root, '图标.png'), await readFile('product/ui/assets/brand.png'), {
      flag: 'wx',
    })
    await writeFile(join(root, '数据.hhdata'), new Uint8Array([1, 0, 255, 254, 48, 15, 0]), {
      flag: 'wx',
    })
    if (process.platform !== 'win32') await symlink(parent, join(root, '链接目录'), 'dir')
    await denied(outside)
    pass('直接请求工作区外的图片路径被拒绝')
    await page.locator('[data-huohuo-entry="ready"]').first().waitFor()
    await send('原生文件回放')
    await page
      .getByText(/已经交付|文件操作已停止/)
      .last()
      .waitFor({ timeout: 30000 })
    assert.ok(!(await body.innerText()).includes('文件操作已停止'), '文件工具执行失败')
    await card('样本.tsv').waitFor()
    assert.match(await readFile(join(root, '手记/访谈.html'), 'utf8'), /开票确认是否晚于签收/)
    pass('原生工具写入任意版式 HTML，读取和局部编辑，另存 SVG 和 TSV')
  } else {
    await page
      .getByRole('list', { name: '最近对话' })
      .locator('li button')
      .filter({ hasText: '成果受控验收' })
      .first()
      .click()
    await card('样本.tsv').waitFor()
    pass('重启后从最近对话找回三份原生文件')
  }
  for (const name of ['访谈.html', '账期.svg', '样本.tsv']) {
    assert.equal(await card(name).locator(':scope > button').isVisible(), true)
    await download(name, join(root, '手记', name))
    pass(name + ' 原生卡片保留，下载与当前文件字节一致')
  }
  await denied(join(root, '手记/访谈.html'))
  await denied(root)
  pass('即使文件已经通过对话交付，未绑定会话的裸路径仍然被拒绝')
  await open('访谈.html')
  await previewHtml()
  await shot('native-html')
  await page.locator('[data-textpreview-tool=reload]').last().click()
  await previewHtml()
  pass('从文件卡片打开 HTML，原生右栏展示修改后的内容和重新加载按钮')
  const viewer = page.locator('[data-document-viewer-menu]:visible').last()
  await viewer.click()
  await page.getByText('代码', { exact: true }).last().click()
  await page
    .locator('[data-code-preview], [data-code-viewer]')
    .filter({ hasText: '<!doctype html>' })
    .last()
    .waitFor()
  await viewer.click()
  await page.getByText('HTML', { exact: true }).last().click()
  await previewHtml()
  pass('HTML 可以切换至代码视图并回到原生预览')
  const inline = page.locator('code > button').filter({ hasText: '账期.svg' }).last()
  await inline.click()
  await page.locator('[data-image-preview] img').last().waitFor()
  assert.equal(
    await page
      .locator('[data-image-preview] img')
      .last()
      .evaluate((img) => img.naturalWidth),
    680,
  )
  await shot('native-svg')
  pass('正文文件名打开原生 SVG 图片查看器')
  await open('样本.tsv')
  await page.locator('[data-document-preview$="/excel"] canvas').first().waitFor()
  pass('第三份 TSV 使用原生表格预览，文件下标不限于前两份')
  assert.ok(
    await page.evaluate(() => {
      const column = document.querySelector(
        '[data-sidebar-right-panel=push][data-sidebar-right-open]',
      )
      const chat = document.querySelector('[data-huohuo-chat-body]')
      return (
        !!column &&
        !!chat &&
        chat.getBoundingClientRect().right <= column.getBoundingClientRect().left + 1
      )
    }),
    '右栏不得遮挡对话或下载按钮',
  )
  pass('打开右栏后聊天区随之缩小')
  const panel = page.locator('[data-sidebar-right-panel=fullscreen][data-sidebar-right-open]')
  await page.locator('[data-sidebar-right-mode=fullscreen]:visible').first().click()
  await panel.waitFor()
  await panel.locator('[data-sidebar-right-mode=push]').first().click()
  await page.locator('[data-sidebar-right-panel=push][data-sidebar-right-open]').waitFor()
  await page.locator('[data-sidebar-right-toggle]:visible').last().click()
  await page
    .locator('[data-sidebar-right-panel][data-sidebar-right-open]')
    .waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 390, height: 844 })
  await open('访谈.html')
  await panel.waitFor()
  await previewHtml()
  await shot('native-mobile')
  await panel.locator('[data-sidebar-right-toggle]').last().click()
  await panel.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 1440, height: 920 })
  pass('全屏、恢复、收起及窄屏预览后返回聊天')
  if (!again) {
    await send('图像与原件回放')
    await page
      .getByText(/图像与原件回放已结束|读图失败|文件操作已停止/)
      .last()
      .waitFor()
    assert.ok((await body.innerText()).includes('图像与原件回放已结束'), '原生图片工具没有返回图像')
    pass('支持图片的受控模型通过 read_image 取得 PNG 图片块')
  }
  for (const name of ['数据.hhdata', '图标.png']) {
    await download(name, join(root, name))
    await denied(join(root, name))
  }
  await open('图标.png')
  await page.locator('[data-image-preview] img:visible').last().waitFor()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-image-preview] img')].some(
      (image) => image.clientWidth && image.naturalWidth,
    ),
  )
  await open('访谈.huohuo-deliverables.html')
  await previewHtml()
  pass('PNG 原生预览、自定义二进制原样下载，普通文件名包含成果目录字样时仍能预览')
  await page.locator('[data-sidebar-right-toggle]:visible').last().click()
  if (!again) {
    await send('原件覆盖回放')
    await visible('DSH 拒绝覆盖原稿')
    assert.equal(await readFile(join(root, '未读取的原稿.txt'), 'utf8'), '原稿内容')
    pass('DSH 版本检查拒绝直接覆盖尚未读取的原稿')
    const pluginDir = join(parent, 'node_modules', '@pab-iprg', 'huohuo-dsh')
    await mkdir(pluginDir, { recursive: true })
    await writeFile(join(pluginDir, 'component-release.json'), '{"fixture":"合成安装清单"}', {
      flag: 'wx',
    })
    await send('安装清单回放')
    await visible('已拒绝访问程序文件')
    assert.equal(await button('允许一次').count(), 0)
    pass('读取安装清单在请求文件审批前已被拒绝')
    await send('外部拒绝回放')
    await button('拒绝').waitFor()
    await visible('外部合成资料.txt')
    await button('拒绝').click()
    await visible('文件操作已停止')
    await denied(outside)
    pass('工作区外读取展示实际文件并支持拒绝')
    await send('外部授权回放')
    await button('允许一次').click()
    await visible('已核对外部示例')
    await denied(outside)
    pass('单次读取授权成功，原生图片接口不得复用授权')
    if (process.platform !== 'win32') {
      await send('符号链接回放')
      await button('拒绝').waitFor()
      await button('拒绝').click()
      await page.getByText('文件操作已停止', { exact: false }).nth(1).waitFor()
      pass('工作区内符号链接指向外部时仍需批准')
    }
    await send('外部写入回放')
    await button('允许一次').waitFor()
    await assert.rejects(stat(join(parent, '外部输出.txt')), { code: 'ENOENT' })
    await button('允许一次').click()
    await visible('外部写入回放已结束')
    assert.equal(await readFile(join(parent, '外部输出.txt'), 'utf8'), '仅限受控验收')
    pass('外部写入仅在单次批准后发生')
    await send('外部编辑回放')
    await button('允许一次').waitFor()
    assert.equal(await readFile(outside, 'utf8'), '外部示例内容')
    await button('允许一次').click()
    await visible('外部编辑回放已结束')
    assert.equal(await readFile(outside, 'utf8'), '外部示例内容已修订')
    pass('对已批准读取的工作区外文件进行编辑，仍需单独批准才会修改')
    await send('外部交付回放')
    await button('允许一次').waitFor()
    await button('允许一次').click()
    await visible('外部交付回放已结束')
    await download('外部合成资料.txt', outside)
    await open('外部合成资料.txt')
    await page
      .locator('[data-textpreview-body]')
      .filter({ hasText: '外部示例内容已修订' })
      .last()
      .waitFor()
    pass('外部交付另行请求批准，可预览和下载已授权版本')
    await denied(outside)
  } else {
    const blocked = page.waitForResponse((res) =>
      res.url().includes('/huohuo/deliverables/download?'),
    )
    await card('外部合成资料.txt').getByRole('button', { name: '下载', exact: true }).click()
    assert.equal((await blocked).status(), 403)
    await card('外部合成资料.txt').getByRole('status').filter({ hasText: '重新交付' }).waitFor()
    pass('重启后工作区外文件失去临时查看授权')
  }
  assert.deepEqual(errors, [])
  pass('浏览器无 pageerror')
  report.status = 'passed'
} catch (error) {
  await shot('native-failure').catch(() => {})
  report.errors = errors.slice(0, 3)
  report.visible = await page
    .locator('body')
    .innerText()
    .then((s) => s.slice(-1500))
    .catch(() => '')
  throw error
} finally {
  await browser.close()
  await writeFile(
    join(out, again ? 'native-restart.json' : 'native.json'),
    JSON.stringify(report, null, 2),
    { mode: 0o600 },
  )
}
