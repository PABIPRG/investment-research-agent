/** One real local DSH instance across restart. Only model, directory and market readers are synthetic. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { connectionRow, connectionAction, switchSource, selectSetting, choosePrimary } from './uat-source-controls.mjs'

const out = resolve(process.env.HUOHUO_SMOKE_OUT)
const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
await readFile(join(runtime.instance, 'lifecycle.seeded'))
const { browser, page, button, enter, errors, origin } = await controlBrowser(out, {
  width: 1360,
  height: 910,
})
const checks = []
const pass = (text) => {
  checks.push(text)
  console.log('通过', text)
}
const shot = (name) => page.screenshot({ path: join(out, 'lifecycle-' + name + '.png') })
const windows = async () =>
  (await readFile(join(runtime.instance, 'windows.tsv'), 'utf8'))
    .trim()
    .split('\n')
    .map((l) => l.split('\t'))
const dialog = page.locator('dialog[open]').last()
const panel = page.getByRole('region', { name: '行情与基础数据源' })
const card = (name) => connectionRow(panel, name)
const click = (label, scope = dialog) =>
  scope.getByRole('button', { name: label, exact: true }).click()
const seen = (pattern) =>
  page
    .getByText(pattern, { exact: typeof pattern === 'string' })
    .last()
    .waitFor()
const idle = () => page.getByText('正在处理', { exact: true }).first().waitFor({ state: 'hidden' })
async function send(text, fresh = false) {
  await idle()
  if (fresh) {
    await button('新对话').first().click()
    await page.locator('[data-huohuo-entry="ready"][data-arrival="true"]').waitFor()
  }
  const editor = page.locator('[contenteditable=true]:visible').first()
  await editor.fill(text)
  await editor.press('Enter')
}
async function answer(label) {
  await page.getByText(label, { exact: true }).last().click()
  const submit = page.getByRole('button', { name: /^提交/ }).last()
  if (await submit.isVisible()) await submit.click()
}
async function settings() {
  await button('设置').first().click()
  await button('资料源').first().click()
  await card('日线乙').waitFor()
}
async function closeSettings() {
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'hidden' })
}
async function initial() {
  const codes = ['001280', '300149', '688775', '688322', '688825', '920185', '00700']
  await send(
    '帮我看一下中国铀业、睿智医药、影石创新、奥比中光、长鑫科技、贝特瑞和腾讯控股，最近有什么变化？',
    true,
  )
  for (const code of codes)
    await page
      .getByText(new RegExp('^股票 · .* · ' + code + ' · '))
      .first()
      .click()
  await page.getByRole('button', { name: /^提交/ }).last().click()
  await seen('受控回放已确认 7 只，' + codes.join('、') + '。待核对 0 只。')
  await shot('seven')
  pass('沪深五股、北交所和港股逐项确认')
  await send('约定回放，修改到价提醒', true)
  await seen(/确认保存「合成到价提醒」第 1 版来源约定/)
  await answer('确认执行')
  await seen(/已收到约定回执第 1 版/)
  pass('聊天确认到价委托的行情账户')
}
async function start() {
  const before = await windows()
  assert.equal(before.length, 1)
  await send('模拟起点回放，核对回测后开始模拟', true)
  await seen(/日线甲.*新一段模拟/)
  await shot('ask')
  await answer('暂不执行')
  await seen('已取消本次模拟')
  assert.deepEqual(await windows(), before)
  await send('模拟起点回放，请再核对')
  await seen(/日线甲.*新一段模拟/)
  await answer('确认执行')
  await seen('模拟已执行，运行结果仅供本地查看')
  const records = await windows()
  assert.deepEqual(records, [before[0], before[0]])
  pass('聊天取消不取行情，再确认才复核原窗口并开始模拟')
}
async function remove() {
  await idle()
  await settings()
  await click('委托与策略的资料源', panel)
  await dialog
    .getByText(/主用 聊天账户/)
    .first()
    .waitFor()
  await click('取消')
  await switchSource(card('日线甲'), false)
  await connectionAction(card('日线甲'), '移除连接')
  await seen('有 1 项需要处理')
  await selectSetting(dialog.getByRole('combobox', { name: '换源演练的处理方式' }), 'rebind')
  await choosePrimary(dialog, /日线乙/)
  await click('确认暂停模拟并改用所选来源')
  await click('核对移除方案')
  await seen(/暂停模拟，单独保留旧记录/)
  await shot('review')
  await click('确认处理并移除')
  await seen('已移除连接和本机凭据')
  await click('完成')
  await card('日线甲').waitFor({ state: 'hidden' })
  await closeSettings()
  assert.equal((await windows()).length, 2)
  pass('停用日线甲，在移除页单独核对日线乙，不自动续跑')
}

async function history(resumed = false) {
  const data = await windows()
  assert.equal(data.length, resumed ? 4 : 3)
  assert.notEqual(data[0][0], data[2][0])
  assert.ok(Number(data[2][3]) >= 365)
  if (resumed) assert.deepEqual(data[2], data[3])
  await settings()
  assert.equal(await card('日线甲').count(), 0)
  await click('委托与策略的资料源', panel)
  await dialog
    .getByText(/主用 聊天账户/)
    .first()
    .waitFor()
  await dialog
    .getByText(/主用 日线乙/)
    .first()
    .waitFor()
  await click('取消')
  await closeSettings()
  await button('验证与演进').first().click()
  await button(resumed ? '跟踪中（1）' : '待处理（1）').waitFor()
  await button('换源演练').first().click()
  const past = dialog
    .locator('details')
    .filter({ has: page.getByText(/历史模拟 · 第 1 段/) })
    .last()
  await past.locator('summary').first().click()
  await dialog.getByText('上次回测采用的资料').click()
  await past.getByText(/本段末日净值/).scrollIntoViewIfNeeded()
  assert.match(await past.innerText(), /本段收益单独计算[\s\S]*日线甲/)
  assert.match(await dialog.innerText(), /上次回测采用的资料[\s\S]*日线乙/)
  assert.equal(await dialog.locator('summary').filter({ hasText: '历史模拟' }).count(), 1)
  if (!resumed) assert.doesNotMatch(await dialog.innerText(), /再跟踪 \d+ 个交易日|正在运行回测/)
  await shot(resumed ? 'new-segment' : 'prior-segment')
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .getByText(/本段末日净值/)
    .last()
    .scrollIntoViewIfNeeded()
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('mobile-history')
  await page.setViewportSize({ width: 1360, height: 910 })
  pass('移除后旧轨迹仍能核实，桌面和窄屏可分别查看甲、乙两段依据')
}
async function resume() {
  const before = await windows()
  await click('确认模拟起点')
  await seen(/日线乙.*上段截止.*新一段模拟/)
  await shot('start-confirm')
  await click('暂不执行')
  assert.deepEqual(await windows(), before)
  await click('确认模拟起点')
  await click('确认并开始模拟')
  await button('确认并开始模拟').waitFor({ state: 'hidden' })
  await page.reload()
  await history(true)
  pass('新回测不会自动续接，确认新起点才复核整窗并开始跟踪，刷新后仍只有一段旧记录')
}

async function download() {
  assert.equal((await windows()).length, 4)
  const records = []
  for (const format of ['CSV', 'Excel', 'JSON']) {
    const fresh = !records.length
    await send('交付回放 ' + format, fresh)
    await seen(new RegExp('已生成 ' + format.toUpperCase() + ' 合成研究成果'))
    await idle()
    const cards = page.locator('[data-presented-file]')
    const rows = []
    for (const idx of [-2, -1]) {
      const [file, response] = await Promise.all([
        page.waitForEvent('download'),
        page.waitForResponse((r) => r.url().includes('/api/huohuo/deliverables/download?')),
        click('下载', cards.nth(idx)),
      ])
      assert.equal(response.status(), 200)
      const url = new URL(response.url())
      const bytes = await readFile(await file.path())
      assert.ok(!bytes.includes('PRIVATE-SUPPLIER-RESPONSE'))
      if (idx === -1) {
        const note = JSON.parse(bytes)
        assert.equal(note.content_kind, 'evidence')
        assert.equal(note.inputs[0].channel, 'akshare')
        assert.equal(note.inputs[0].upstream, 'eastmoney')
        assert.ok(note.inputs[0].version)
        assert.equal('data' in note.sources[note.evidence_ids[0]], false)
      }
      rows.push({
        url: url.pathname + url.search,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      })
    }
    records.push(...rows)
    pass(format + ' 主文件和交付说明真实下载，清单标出实际渠道和上游')
  }
  await shot('deliveries')
  await writeFile(join(out, 'links.json'), JSON.stringify(records, null, 2))
}
async function checkLinks(block = false) {
  const links = JSON.parse(await readFile(join(out, 'links.json'), 'utf8'))
  assert.equal(links.length, 6)
  for (const { url, sha256 } of links) {
    assert.ok(url.startsWith('/api/huohuo/deliverables/download?'))
    const response = await page
      .context()
      .request.get(new URL(url, origin).href, { maxRedirects: 0 })
    if (block) assert.ok([400, 403, 404, 409].includes(response.status()))
    else {
      assert.equal(response.status(), 200)
      assert.equal(
        createHash('sha256')
          .update(await response.body())
          .digest('hex'),
        sha256,
      )
    }
  }
  pass(block ? '权限取消后六条旧链接全部拒绝' : '三种主文件和说明在重启后逐字节一致')
}
async function revoke() {
  await checkLinks()
  await settings()
  await switchSource(card('AKShare 聚合公开接口'), false)
  await checkLinks(true)
  await page.reload()
  await checkLinks(true)
  assert.equal((await windows()).length, 4)
}

const filingGoal = '跟进影石创新的更正公告'
async function fileMandate() {
  await send('公告委托回放，请帮我持续跟进影石创新的更正公告。', true)
  await page
    .getByText(/^上市公司 · 影石创新 · 688775 · /)
    .first()
    .click()
  const submit = page.getByRole('button', { name: /^提交/ }).last()
  if (await submit.isVisible()) await submit.click()
  await seen(/近 30 日的沪深公司公告清单.*不读取正文/)
  await answer('确认执行')
  await seen('公告委托已保存，待绑定来源。')
  pass('聊天核对对象和公告范围，确认后等待绑定')
}
async function filingDetail() {
  await button('我的委托').first().click()
  const card = page
    .getByRole('list', { name: '委托列表' })
    .getByRole('listitem')
    .filter({ has: page.getByText(filingGoal, { exact: true }) })
  await card.getByRole('button', { name: /详情$/ }).click()
}
async function bindFiling() {
  await settings()
  await click('委托与策略的资料源', panel)
  const item = dialog.locator('li').filter({ has: page.getByText(filingGoal, { exact: true }) })
  await click('选择资料源', item)
  const field = dialog.getByRole('combobox', { name: '主用', exact: true })
  await selectSetting(field, /合成披露/)
  await click('核对约定')
  await click('确认保存约定')
  await seen('已保存来源约定')
  // The receipt renders before the setting list finishes refreshing.
  await dialog.getByText('正在核对…', { exact: true }).waitFor({ state: 'hidden' })
  await click('完成')
  await dialog.waitFor({ state: 'hidden' })
  await closeSettings()
  await page.reload()
  await filingDetail()
  await click('查看或更换')
  await seen(/主用 合成披露/)
  await click('取消')
  await click('修改约定')
  assert.equal(await dialog.getByRole('combobox', { name: /研究资料/ }).innerText(), '公司公告')
  await seen(/核对近 30 日的公告标题/)
  await shot('filing-scope')
  await click('取消修改')
  pass('页面选择公告渠道，刷新后仍为公司公告，取消修改保留约定')
}

// 无须在问题中额外加“已有委托”来绕过证券名单识别。
const filingHistoryQuery = '公告历史回放，请核对已保存的更正公告。'
async function filingHistory() {
  await readFile(join(runtime.instance, 'filings.completed'))
  await send(filingHistoryQuery, true)
  await seen('已核对原文位置，合成披露事项更正公告。')
  pass('聊天读取已保存的研究，能定位到具体公告')
  await send('交付回放 JSON，省略公告来源，仅列出市场数据。')
  await seen('公告用途受限，未生成文件。')
  assert.equal(await page.locator('a[href*="/deliverables/download"]').count(), 0)
  pass('对话读过受限公告，只引用另一份市场数据仍不能导出')
  await idle()
  await filingDetail()
  await seen('公司公告更新')
  await seen(/每 5 分钟核对近 30 日的公司公告清单/)
  await dialog.getByText('研究记录', { exact: false }).first().click()
  const summaries = dialog.getByText('查看这次研究的内容与依据', { exact: true })
  await summaries.first().waitFor()
  assert.equal(await summaries.count(), 2)
  await summaries.first().click()
  await seen(/新公告标题标明更正，未核对正文。/)
  const filings = dialog.getByRole('region', { name: '本次公司公告' })
  await filings.first().waitFor()
  const href = (n) =>
    'https://www.cninfo.com.cn/new/disclosure/detail?stockCode=688775&orgId=synthetic&announcementId=' +
    n
  const links = filings.first().getByRole('link')
  assert.deepEqual(await links.allTextContents(), [
    '合成披露事项更正公告 ↗',
    '合成披露事项公告 ↗',
  ])
  for (const n of [2, 1]) assert.equal(await links.nth(2 - n).getAttribute('href'), href(n))
  assert.match(await filings.first().innerText(), /发布时间 .*15:00:00[\s\S]*发布时间 .*10:00:00/)
  assert.doesNotMatch(await dialog.innerText(), /该来源未提供外部链接/)
  await shot('filing-history')
  await summaries.last().click()
  assert.equal(await filings.count(), 2)
  assert.equal(await filings.last().getByRole('link').count(), 1)
  assert.equal(await filings.last().getByRole('link').getAttribute('href'), href(1))
  const evidence = dialog.getByRole('link', { name: '查看本次留存依据 1' }).first()
  const url = new URL(await evidence.getAttribute('href'), origin)
  assert.equal(url.origin, origin)
  const response = await page.request.get(url.href, { maxRedirects: 0 })
  assert.equal(response.status(), 200)
  const html = await response.text()
  assert.match(html, /合成披露事项更正公告/)
  await page.setViewportSize({ width: 390, height: 844 })
  await links.first().scrollIntoViewIfNeeded()
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await shot('filing-mobile')
  pass('重启后原清单和更正记录分开，核对时间、原文地址、留存依据及窄屏')
}

async function filingSummary() {
  await readFile(join(runtime.instance, 'filings.completed'))
  await send(filingHistoryQuery, true)
  await seen('仅可查看历史摘要，无法完整复核。')
  await idle()
  await filingDetail()
  await dialog.getByText('研究记录', { exact: false }).first().click()
  const warnings = dialog.getByText(/只能查看获准保留的摘要，无法完整复核/)
  await warnings.first().waitFor()
  assert.equal(await warnings.count(), 2)
  await dialog.getByText('查看这次研究的内容与依据', { exact: true }).first().click()
  assert.equal(await dialog.getByRole('link', { name: /本次留存依据|合成披露/ }).count(), 0)
  assert.doesNotMatch(await dialog.innerText(), /当前用于后续比较的参照结果/)
  await shot('filing-summary')
  pass('缺少原始依据时，聊天和页面只给摘要，无失效链接和比较基准')
}

try {
  const mode = process.argv[2] ?? 'start'
  assert.ok(
    [
      'start',
      'simulate',
      'remove',
      'restart',
      'verify',
      'downloads',
      'revoke',
      'filings',
      'bind-filings',
      'filing-history',
      'filing-summary',
    ].includes(mode),
  )
  await enter()
  page.setDefaultTimeout(12000)
  if (mode === 'filing-history') await filingHistory()
  if (mode === 'filing-summary') await filingSummary()
  if (mode === 'filings') await fileMandate()
  if (['filings', 'bind-filings'].includes(mode)) await bindFiling()
  if (mode === 'start') await initial()
  if (['start', 'simulate'].includes(mode)) await start()
  if (['start', 'simulate', 'remove'].includes(mode)) await remove()
  if (mode === 'restart') {
    await history()
    await resume()
  }
  if (mode === 'verify') await history(true)
  if (mode === 'downloads') await download()
  if (mode === 'revoke') await revoke()
  assert.deepEqual(errors, [])
  await writeFile(join(out, 'lifecycle-' + mode + '.json'), JSON.stringify(checks, null, 2))
} catch (e) {
  if (!(await page.locator('input[type=password]').count())) await shot('failure')
  console.error(
    '页面操作',
    (await page.getByRole('button').allTextContents())
      .filter((t) => t.trim())
      .join('|')
      .slice(-350),
  )
  throw e
} finally {
  await browser.close()
}
