// 真实 DSH 问答与本地 SQLite。不同调用编号重试，只回放合成行情和站内记录。
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser } from './uat-dsh-browser.mjs'
import { selectSetting } from './uat-source-controls.mjs'

export async function verifyMandateCreate(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const config = JSON.parse(await readFile(join(runtime.instance, 'instance.json'), 'utf8'))
  assert.equal(config.host, '127.0.0.1')
  assert.equal(config.port, runtime.api)
  assert.equal(config.provider, 'huohuo-test')
  const { page, browser, enter, button, errors } = await controlBrowser(out, { width: 1350, height: 895 })
  const card = page.locator('[data-question-key] > section')
  const editor = page.locator('[contenteditable="true"]:visible').first()
  const report = { synthetic: true, external: false, checks: [], screenshots: [], phases: {} }
  const pass = (name) => {
    report.checks.push(name)
    console.log(name)
  }
  async function list() {
    const response = await fetch('http://127.0.0.1:' + config.port + '/mandates', {
      headers: { Authorization: 'Bearer ' + config.user_token },
      redirect: 'error',
    })
    assert.equal(response.status, 200)
    return (await response.json()).items
  }
  async function shot(file) {
    await page.screenshot({ path: join(out, file) })
    report.screenshots.push(file)
  }
  async function advance(phase, points, sent) {
    const response = await fetch('http://127.0.0.1:' + config.port + '/fixture/index', {
      method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + config.user_token, 'content-type': 'application/json' },
      body: JSON.stringify({ phase }),
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    report.phases[phase] = result
    assert.deepEqual(result.points, points)
    assert.equal(result.sent, sent)
    assert.equal(result.state, phase === 'stale' ? 'awaiting_quote' : 'open')
    await button('刷新记录').click()
  }
  async function submit(mode) {
    await editor.fill('实体回放 ' + mode)
    await editor.press('Enter')
  }
  async function answer(name) {
    const option = card.getByRole('radio', { name, exact: typeof name === 'string' })
    await option.click()
    await page.keyboard.press('Enter')
    await option.waitFor({ state: 'hidden' })
  }
  async function completed(mode) {
    await page
      .getByText('回执验证通过（' + mode + '）', { exact: false })
      .last()
      .waitFor()
    assert.equal(await card.count(), 0)
    const records = (await readFile(join(runtime.instance, 'proof.jsonl'), 'utf8'))
      .trim()
      .split('\n')
    const proof = JSON.parse(records.at(-1))
    assert.equal(proof.mode, mode)
    assert.equal(proof.outcome, true)
    return proof
  }
  try {
    page.setDefaultTimeout(18000)
    await enter()
    assert.equal((await list()).length, 0)
    pass('从本次认证入口进入并刷新，独立实例初始委托为空')

    await submit('保存取消')
    await answer(/科士达.*002518/)
    await answer('取消')
    await completed('保存取消')
    assert.equal((await list()).length, 0)
    pass('模型换编号重试，取消后不再弹窗，未写入委托')

    await submit('保存重试')
    await card.getByRole('radio', { name: '确认执行', exact: true }).waitFor()
    await shot('save.png')
    await answer('确认执行')
    const saved = await completed('保存重试')
    const before = await list()
    assert.equal(before.length, 1)
    assert.equal(before[0].mandate.mandate_id, saved.b.data.mandate.mandate_id)
    assert.match(before[0].mandate.source_message_ref, /^message:[0-9a-f]{64}$/)
    pass('新指令复用已确认的对象，只问一次保存。两次不同调用取得同一份持久回执，列表一条')
    await shot('reused.png')

    await page.setViewportSize({ width: 390, height: 844 })
    await submit('保存未支持指数')
    await answer(/中证500/)
    await completed('保存未支持指数')
    assert.equal((await list()).length, 1)
    pass('未接入的指数在保存前被拒绝，两次尝试均没有保存弹窗，没有新增委托')
    await shot('unsupported-phone.png')

    await submit('保存指数')
    await answer(/上证指数/)
    await card.getByRole('radio', { name: '确认执行', exact: true }).waitFor()
    const approval = await card.innerText()
    assert.match(approval, /上证指数（000001.SH）点位不高于 3500 点/)
    assert.match(approval, /首次检查已满足就提醒，持续满足不重复/)
    assert.match(approval, /最短提醒间隔 60 分钟/)
    assert.doesNotMatch(approval, /元\/股/)
    assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await shot('index-approval-phone.png')
    await answer('确认执行')
    const index = await completed('保存指数')
    assert.equal(index.a.data.revision.scope.entity_id, 'INDEX:SSE:000001')
    assert.equal(index.a.data.revision.contact_policy.condition.unit, 'point')
    assert.equal(index.a.data.execution_mode, 'program_price')
    assert.equal((await list()).length, 2)
    pass('窄屏原生授权列出指数、点位及首次提醒方式，第二次调用复用同一回执')

    await page.reload()
    const nav = page.locator('[data-huohuo-navigation]')
    await page.setViewportSize({ width: 1350, height: 895 })
    await nav.getByText('我的委托', { exact: true }).click()
    const cards = page.getByRole('list', { name: '委托列表' }).getByRole('listitem')
    await cards.getByText('股价不高于 10 元', { exact: true }).waitFor()
    const target = cards.filter({ hasText: '上证指数' })
    const dialog = page.getByRole('dialog', { name: /委托详情/ })
    const show = () => target.getByRole('button', { name: '详情' }).click()
    async function close() {
      await page.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
    assert.equal(await cards.count(), 2)
    assert.equal(await target.count(), 1)
    assert.match(await target.innerText(), /000001/)
    assert.deepEqual(new Set((await list()).map((v) => v.mandate.mandate_id)),
      new Set([before[0].mandate.mandate_id, index.a.data.mandate.mandate_id]))
    pass('刷新后股票与指数各有一项委托，均能按原始编号找到')
    const search = page.getByRole('searchbox', { name: '搜索委托' })
    await search.fill('000001.SH')
    assert.equal(await cards.count(), 1)
    assert.equal(await target.count(), 1)
    await search.fill('000001.SZ')
    assert.equal(await cards.count(), 0)
    await search.fill('000001 3500点')
    assert.equal(await target.count(), 1)
    await search.press('Escape')
    assert.equal(await cards.count(), 2)
    pass('按交易所和代码搜索上证指数，叠加当前点位且能一键恢复全部委托')
    const filters=page.getByRole('group', {name:'按委托状态筛选'})
    await filters.getByRole('button',{name:'需我处理 2'}).click()
    assert.equal(await cards.count(),2)
    await shot('source-list.png')
    await page.setViewportSize({width:390,height:844})
    const direct=target.getByRole('button', {name:'选择资料源',exact:true})
    await direct.scrollIntoViewIfNeeded()
    await shot('source-list-phone.png')
    await direct.click()
    const sourceDialog=page.getByRole('dialog',{name:'委托与策略的资料源',exact:true})
    await sourceDialog.getByRole('combobox',{name:'主用'}).first().waitFor()
    assert.equal(await dialog.count(),0,'列表快捷入口直接打开资料源')
    await page.keyboard.press('Escape')
    await sourceDialog.waitFor({state:'hidden'})
    assert.ok(await direct.evaluate(el=>document.activeElement===el))
    await page.setViewportSize({width:1350,height:895})
    await filters.getByRole('button',{name:'全部',exact:true}).click()
    pass('待处理筛选和窄屏选来源入口可用，取消后焦点回到原行')
    const reminder = page.locator('aside[data-huohuo-reminder]')
    const reminderText = async () => {
      await reminder.waitFor()
      return reminder.getByRole('status').innerText()
    }
    async function approveIndexSources(revising = false) {
      await dialog.getByRole('button', { name: '选择资料源', exact: true }).click()
      const sources = page.getByRole('dialog', { name: '委托与策略的资料源', exact: true })
      const primary = sources.getByRole('combobox', { name: '主用', exact: true })
      await primary.first().waitFor()
      assert.equal(await primary.count(), 2)
      for (const field of await primary.all()) await selectSetting(field, /新浪/)
      const review = sources.getByRole('button', { name: '核对约定', exact: true })
      if (revising) await shot('index-source-review.png')
      assert.equal(await reminder.isVisible(), false, '编辑来源时提醒应让位')
      await review.click()
      const confirm = sources.getByRole('button', { name: '确认保存约定', exact: true })
      await confirm.waitFor()
      assert.equal(await reminder.isVisible(), false, '核对来源约定时提醒应让位')
      await confirm.click()
      await sources.getByText('已保存来源约定').waitFor()
      await sources.getByRole('button', { name: '完成', exact: true }).click()
      await dialog.getByRole('button', { name: '查看或更换' }).waitFor()
      assert.equal(await reminder.isVisible(), false, '返回委托详情时仍应让位')
    }
    await show()
    await dialog.getByText('请先选择行情来源',{exact:true}).waitFor()
    await shot('source-overview.png')
    await approveIndexSources()
    await close()
    await filters.getByRole('button',{name:'需我处理 1'}).click()
    assert.equal(await cards.count(),1)
    assert.equal(await target.count(),0)
    await filters.getByRole('button',{name:'全部',exact:true}).click()
    pass('新委托等待确认，从详情分别选定指数行情和交易日历后开始检查')
    await advance('stale', [], 0)
    await target.getByText('行情待更新', { exact: true }).first().waitFor()
    await shot('index-stale.png')
    pass('首条行情已过期，页面显示行情待更新且没有提醒')
    await advance('first', [3490], 1)
    await advance('hold', [3490, 3485], 1)
    await advance('leave', [3490, 3485, 3510], 1)
    await advance('again', [3490, 3485, 3510, 3500], 2)
    const originalReminder = await reminderText()
    let reminderCommands = 0
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/api/huohuo/app-notification-command')) {
        reminderCommands++
      }
    })
    await show()
    await dialog.getByRole('button', { name: /^提醒记录/ }).click()
    const reviews = dialog.getByRole('region', { name: '复核与提醒记录' })
    const delivered = reviews.getByText('已送达应用内', { exact: true })
    await delivered.first().waitFor()
    assert.equal(await delivered.count(), 2)
    assert.equal(await reviews.getByRole('article').count(), 4)
    assert.match(await reviews.innerText(), /3500 点/)
    assert.doesNotMatch(await reviews.innerText(), /元\/股|股价/)
    await delivered.first().scrollIntoViewIfNeeded()
    await shot('index-reminders.png')
    pass('3490 点首次达标提醒，3485 点不重复，回到 3510 后再到 3500 点第二次提醒')
    await close()
    assert.equal(await reminderText(), originalReminder)
    await show()
    await dialog.getByRole('button', { name: '修改约定', exact: true }).click()
    const threshold = dialog.getByLabel('提醒点位（点）', { exact: true })
    await threshold.fill('0')
    const save = dialog.getByRole('button', { name: '确认保存', exact: true })
    assert.equal(await save.isDisabled(), true)
    await threshold.fill('3480')
    assert.equal(await save.isEnabled(), true)
    await shot('index-edit.png')
    await save.click()
    await dialog.getByText(/指数点位.*3480 点/).first().waitFor()
    await approveIndexSources(true)
    pass('修改点位后需重新确认这一版委托的行情和日历，不沿用旧授权执行')
    await close()
    assert.equal(await reminderText(), originalReminder)
    assert.equal(reminderCommands, 0, '提醒让位不能代替用户收起或确认')
    await shot('index-reminder-restored.png')
    await reminder.getByRole('button', { name: '查看这次提醒' }).click()
    const returned = reviews.getByRole('article', { name: '本次回访的复核记录' })
    await returned.getByText('已送达应用内', { exact: true }).waitFor()
    assert.match(await returned.innerText(), /3500 点/)
    await close()
    pass('无需收起提醒即可核对并保存来源。关闭最后一层后原提醒恢复，点击可回看修改前的记录')
    await advance('revision', [3490, 3485, 3510, 3500, 3480], 3)
    assert.equal(report.phases.revision.revision, 2)
    await page.reload()
    await nav.getByText('我的委托', { exact: true }).click()
    await target.getByText(/指数点位不高于 3480 点/).first().waitFor()
    assert.doesNotMatch(await target.innerText(), /3500/)
    await search.fill('3500点')
    assert.equal(await cards.count(), 0)
    await search.fill('上证 3480 点')
    assert.equal(await target.count(), 1)
    await search.press('Escape')
    pass('改约并刷新后只能搜到新点位，旧目标和历史检查没有混入搜索结果')
    await shot('index-card.png')
    await show()
    await dialog.getByText(/指数点位.*3480 点/).first().waitFor()
    await shot('index-saved.png')
    pass('无效点位不能保存，改为 3480 点后新约定生效并可刷新回查')
    await dialog.getByRole('button', { name: /^检查记录/ }).click()
    const records = dialog.locator('[id^="execution-"]')
    await records.first().waitFor()
    assert.equal(await records.count(), 5)
    const old = records.last()
    await old.locator('summary').first().click()
    const snapshot = old.getByRole('region', { name: '本次指数点位快照' })
    assert.match(await snapshot.innerText(), /3490 点/)
    assert.match(await snapshot.innerText(), /3500 点/)
    assert.doesNotMatch(await old.innerText(), /元\/股|股价/)
    await snapshot.scrollIntoViewIfNeeded()
    await shot('index-history.png')
    pass('改约后旧执行仍显示原 3500 点条件和当时的 3490 点')
    const [evidence] = await Promise.all([
      page.waitForEvent('popup'), old.getByRole('link', { name: '查看本次留存依据 1' }).click(),
    ])
    try {
      await evidence.waitForLoadState('domcontentloaded')
      assert.match(await evidence.locator('body').innerText(), /3490\s*点/)
      await evidence.screenshot({path:join(out,'index-evidence.png')})
      report.screenshots.push('index-evidence.png')
    } finally {
      await evidence.close()
    }
    pass('从原执行打开独立依据页，原始报价以点位单位呈现')
    await dialog.getByRole('button', { name: /^参考资料/ }).click()
    await dialog.getByRole('region',{name:'留存资料'}).locator('summary').first().waitFor()
    assert.equal(await dialog.getByText('研究时参考的持仓与自选').count(), 0)
    pass('指数委托不提供持仓或自选绑定，旧历史仍可查看')
    assert.deepEqual(errors, [])
    await writeFile(join(out, 'receipt-uat.json'), JSON.stringify(report, null, 2))
  } catch (error) {
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {})
    throw error
  } finally {
    await browser.close()
  }
}
