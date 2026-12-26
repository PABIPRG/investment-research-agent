// Run only through the isolated synthetic --strategy-chat-uat fixture.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

export async function verifyStrategyChat(out) {
  const runtime = JSON.parse(await readFile(join(out, 'runtime.json'), 'utf8'))
  const { browser, page, enter, errors, button } = await controlBrowser(out, {
    width: 1440,
    height: 940,
  })
  const { send } = stockListControls(page, button)
  const card = page.locator('[data-question-key] > section')
  const reply = (text) => page.getByText(text, { exact: false }).last().waitFor()
  const proof = async () =>
    (await readFile(join(runtime.instance, 'proof.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const date = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10)
  const from = date(41)
  const to = date(1)
  const detail =
    '按自然日，从' +
    from +
    '至' +
    to +
    '。贵州茅台日线布林带，收盘上穿20日均线下方两倍标准差的下轨买入，上穿中轨退出，都在下一根开盘成交。' +
    '允许分数股，佣金5基点，滑点和卖出税为零，四项执行开关关闭。'
  const grants = process.argv.includes('--review-source-grants')
  const decisions = []
  // Leave chat and evidence grants in place so the original backtest is still
  // reviewable. Only the synthetic fixture's background permission is missing.
  async function scopes(removeScheduled = false) {
    return page.evaluate(async (removeScheduled) => {
      const state = await (await fetch('/api/huohuo/data-plane')).json()
      const connections = state.connections.filter((c) =>
        ['baostock', 'akshare', 'sina_tencent'].includes(c.connection_id),
      )
      if (removeScheduled)
        for (const c of connections) {
          const scope = structuredClone(c.scope)
          delete scope.rights.scheduled
          const result = await fetch('/api/huohuo/data-plane-command', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              operation: 'connection',
              command: {
                action: 'update',
                request_id: crypto.randomUUID(),
                connection_id: c.connection_id,
                expected_revision: c.revision,
                scope,
              },
            }),
          })
          if (!result.ok) throw Error('受控权限准备失败')
        }
      return connections.flatMap((c) =>
        c.coverage.filter((t) => t.rights.scheduled === 'allow').map((t) => t.capability),
      )
    }, removeScheduled)
  }
  async function answer(label, pattern) {
    const option = card.getByRole('radio', { name: label, exact: true })
    await option.waitFor()
    assert.match(await card.innerText(), pattern)
    const key = await page.locator('[data-question-key]').getAttribute('data-question-key')
    assert.ok(key)
    await option.click()
    await page.keyboard.press('Enter')
    await page.waitForFunction(
      (id) =>
        ![...document.querySelectorAll('[data-question-key]')].some(
          (el) => el.dataset.questionKey === id,
        ),
      key,
    )
    decisions.push(label)
  }
  page.setDefaultTimeout(18000)
  try {
    await enter()
    await send('帮我测一个贵州茅台最近40天')
    await reply('40 天按自然日还是交易日算')
    assert.equal(await card.count(), 0)
    console.log('通过 先查当前记录，缺少规则和日期口径时先澄清')
    await send(detail + '先预览创建。')
    await answer('暂不执行', /贵州茅台.*标准差/s)
    await reply('未保存策略，也未启动回测')
    console.log('通过 指出缺少的退出字段，按原规则纠正一次，拒绝后无策略和运行记录')
    if (grants) {
      await scopes(true)
      assert.deepEqual(await scopes(), [])
    }
    await send(detail + '请创建并回测。')
    if (grants) {
      const create = card.getByRole('radio', { name: '确认执行', exact: true })
      await create.waitFor()
      assert.match(await card.innerText(), /贵州茅台.*标准差.*后台定时访问/s)
      await create.click()
      decisions.push('确认执行')
      await answer('同时确认来源和权限', /连接使用范围/)
    } else await answer('确认执行', /贵州茅台.*标准差/s)
    await answer('确认执行', new RegExp(from + ' 至 ' + to))
    await reply('样本外成交不足')
    if (grants) {
      assert.deepEqual([...new Set(await scopes())].sort(), ['daily_ohlcv', 'trading_calendar'])
      const data = await page.evaluate(async () => (await fetch('/api/huohuo/strategies')).json())
      assert.deepEqual(Object.values(data.automation.source_members), ['ready'])
      console.log('通过 聊天原生确认仅授予列出的日线和日历后台范围，来源已绑定')
    }
    const trace = await proof()
    assert.equal(trace.filter((row) => row.approval).length, 0, '不应发起文件审批')
    const begin = ['skill', 'read_strategy_records']
    const create = [...begin, 'search_securities', 'manage_strategy']
    assert.deepEqual(
      trace.map((row) => row.calls),
      [
        begin,
        [...create, 'manage_strategy', 'ask_user_question', 'read_strategy_records'],
        [
          ...create,
          'ask_user_question',
          'read_strategy_records',
          'manage_strategy',
          'ask_user_question',
          'read_strategy_records',
        ],
      ],
    )
    assert.equal(await button('允许一次').count(), 0)
    await page.screenshot({ path: join(out, 'strategy-chat-receipt.png') })
    await page.reload()
    await button('验证与演进').click()
    const saved = button('贵州茅台布林带上穿回测')
    await saved.waitFor()
    assert.equal(await saved.count(), 1)
    await saved.click()
    await button('查看回测').first().click()
    await page
      .getByText(/回测结果 ·/)
      .first()
      .waitFor()
    await page.getByText('后段（样本外）', { exact: true }).last().waitFor()
    assert.deepEqual(errors, [])
    await writeFile(
      join(out, 'report.json'),
      JSON.stringify(
        {
          model: 'controlled',
          data: 'synthetic',
          from,
          to,
          trace,
          decisions,
          fileApprovals: 0,
          persisted: true,
          verification: 'insufficient',
        },
        null,
        2,
      ),
    )
    console.log('通过 创建与回测分别确认，工作区文件调用与文件审批均为零，刷新后能打开样本外结果')
  } catch (error) {
    await page.screenshot({ path: join(out, 'failure.png') }).catch(() => {})
    console.error('受控对话回执', await proof().catch(() => []))
    throw error
  } finally {
    await browser.close()
  }
}
