// Only invoked by smoke-skills --strategy-kit-uat on a fresh, synthetic instance.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { resolvePython } from '../runtime/python.mjs'
import { strategyDownloads } from './strategy-downloads.mjs'
import { controlBrowser } from './uat-dsh-browser.mjs'

// Run only on the byte-verified kit from this build, in a new folder without site-packages.
async function editExample(out, zip) {
  const folder = await mkdtemp(join(out, 'author-'))
  const cwd = join(folder, 'huohuo-strategy-author')
  const python = await resolvePython()
  const run = (args, dir = cwd) =>
    promisify(execFile)(python.executable, ['-B', '-S', '-X', 'utf8', ...args], {
      cwd: dir,
      env: { ...process.env, PYTHONPATH: '' },
    })
  await run(['-m', 'zipfile', '-e', zip, folder], folder)
  const rule = JSON.parse(await readFile(join(cwd, 'assets/ma-cross.json'), 'utf8'))
  rule.package_id = 'local.study.ma'
  rule.display_name = '七日均线验收'
  rule.author.name = '验收夹具'
  rule.params_schema.properties.fast.default = 7
  await writeFile(join(cwd, 'my-rule.json'), JSON.stringify(rule))
  await run(['scripts/strategy.py', 'validate', 'my-rule.json'])
  await run(['scripts/strategy.py', 'pack', 'my-rule.json', '-o', 'my-rule.hhstrat.zip'])
  await run(['scripts/strategy.py', 'validate', 'my-rule.hhstrat.zip'])
  return { name: rule.display_name, file: join(cwd, 'my-rule.hhstrat.zip') }
}

export async function verifyStrategyKit(out) {
  const downloads = join(out, 'downloads')
  await mkdir(downloads, { recursive: true })
  const expected = JSON.parse((await strategyDownloads()).__HUOHUO_STRATEGY_DOWNLOADS__)
  const desktop = { width: 1440, height: 960 }
  const { browser, page, button, enter, errors } = await controlBrowser(out, desktop)
  const packages = page.getByRole('dialog', { name: '策略包' })
  const shot = (name) => page.screenshot({ path: join(out, name + '.png') })
  const openPage = async () => {
    await button('验证与演进').click()
    await page.getByRole('heading', { name: '我的策略' }).waitFor()
  }
  const download = async (name, file, bytes) => {
    const event = page.waitForEvent('download')
    await button(name).click()
    const item = await event
    assert.equal(item.suggestedFilename(), file)
    const path = join(downloads, file)
    await item.saveAs(path)
    assert.deepEqual(await readFile(path), bytes)
  }
  const importFile = async (file) => {
    const event = page.waitForEvent('filechooser')
    await button('导入策略包').click()
    await (await event).setFiles(typeof file === 'string' ? resolve(downloads, file) : file)
  }
  const first = expected.demos[0]
  const installed = packages
    .locator('li')
    .filter({ has: page.getByText(first.name, { exact: true }) })
  try {
    await enter()
    await openPage()
    await button('策略包').click()
    await packages.getByText('导出 .hhstrat.zip').first().waitFor()
    await button('下载示例').click()
    await shot('examples')
    await page.context().setOffline(true)
    for (const demo of expected.demos) {
      await download('下载' + demo.name, demo.file, Buffer.from(demo.base64, 'base64'))
    }
    await button('开发指南').click()
    await shot('guide')
    await download('下载指南 (.md)', 'huohuo-strategy-guide.md', Buffer.from(expected.guide))
    await download(
      '下载开发资料包',
      'huohuo-strategy-author.zip',
      Buffer.from(expected.kit, 'base64'),
    )
    const edited = await editExample(out, join(downloads, 'huohuo-strategy-author.zip'))
    await page.context().setOffline(false)
    await importFile('huohuo-strategy-author.zip')
    await packages.getByText(/请先解压开发资料包/).waitFor()
    await importFile({
      name: 'bad.hhstrat.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('not zip'),
    })
    await packages.getByRole('alert').filter({ hasNotText: '开发资料包' }).waitFor()
    assert.equal(await button('确认安装').count(), 0)
    for (const demo of expected.demos) {
      await importFile(demo.file)
      await button('确认安装').waitFor()
      await packages.getByText(demo.name, { exact: true }).waitFor()
      await packages.getByText(demo.summary, { exact: true }).waitFor()
      await button('取消').click()
      assert.equal(await packages.getByText(demo.name, { exact: true }).count(), 0)
    }
    await page.keyboard.press('Escape')
    await packages.waitFor({ state: 'hidden' })
    await page.setViewportSize({ width: 320, height: 680 })
    await page.getByLabel('更多页面操作').click()
    await button('策略包').click()
    for (const [panel, name] of [
      ['下载示例', 'examples'],
      ['开发指南', 'guide'],
    ]) {
      await button(panel).click()
      const body = packages.locator('[data-detail-body]')
      assert.equal(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), true)
      await shot('mobile-' + name)
    }
    await importFile(first.file)
    await button('确认安装').waitFor()
    await shot('mobile-install')
    await button('确认安装').click()
    await installed.getByText('停用').waitFor()
    await importFile(first.file)
    await packages.getByRole('alert').filter({ hasText: '不能重复安装' }).waitFor()
    assert.equal(await packages.getByText(/^已安装 /).count(), 0)
    assert.equal(await button('确认安装').count(), 0)
    await page.setViewportSize(desktop)
    await importFile(edited.file)
    await packages.getByText(edited.name, { exact: true }).waitFor()
    await button('确认安装').click()
    await packages.getByText(/^已安装 七日均线验收/).waitFor()
    await page.reload()
    await openPage()
    await button('策略包').click()
    await installed.getByText('停用').waitFor()
    await page.keyboard.press('Escape')
    await button('新增策略').click()
    const create = page.getByRole('dialog', { name: '保存策略' })
    await create.getByLabel('策略名称').fill('示例包验收')
    await create.getByRole('combobox', { name: '证券名称或代码' }).fill('600519')
    await create.getByRole('option').filter({ hasText: '贵州茅台' }).click()
    await create.getByRole('combobox', { name: /验证规则/ }).click()
    await create.getByRole('option').filter({ hasText: edited.name }).click()
    assert.equal(await create.getByLabel('快均线天数').inputValue(), '7')
    await create.getByLabel('研究假设').fill('验证快慢均线规则在合成行情上的信号。')
    for (const flag of await create.locator('input[type=checkbox][name]').all())
      await flag.uncheck()
    await button('预览策略').click()
    await button('确认执行').click()
    const row = page.getByRole('row').filter({ has: button('示例包验收') })
    await row.getByRole('button', { name: '运行回测' }).click()
    await button('预览回测范围').click()
    await button('确认执行').click()
    await page
      .getByText(/可以查看样本内外结果与行情依据/)
      .first()
      .waitFor({ timeout: 20000 })
    await page.reload()
    await openPage()
    await button('示例包验收').click()
    await button('查看回测').first().click()
    await page
      .getByText(/样本内与样本外回测/)
      .first()
      .waitFor()
    await page
      .getByText(/七日均线验收.*快均线天数 7.*慢均线天数 20/)
      .first()
      .waitFor()
    await shot('backtest')
    assert.deepEqual(errors, [])
    console.log(
      '策略包浏览器验收通过，离线下载、改写打包、文件校验、取消与确认安装、刷新、策略创建与合成回测均已核对。',
    )
  } catch (error) {
    await shot('failure').catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
}
