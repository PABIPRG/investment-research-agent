/** A fresh installed phase-five consumer. Its controlled model never picks the answers. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { controlBrowser, stockListControls } from './uat-dsh-browser.mjs'

const root = resolve(process.env.HUOHUO_SPIKE_ROOT ?? '')
assert.match(root, /^\/(?:private\/)?tmp\/huohuo-plugin-phase5-[\w-]+$/)
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const run = await read(join(root, 'runtime.json'))
assert.equal(run.root, root)
assert.equal(run.environment, 'controlled local single-plugin spike')
assert.equal(run.fixture, 'plugin-phase5')
assert.equal(run.instance, join(root, 'dsh/profiles/huohuo/huohuo-data'))
const restart = process.argv.includes('--restart')
const baseline = join(root, 'stock-list-evidence.json')
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const codes = ['001280', '300149', '688775', '688322', '688825', '920185', '00700']
const five = '帮我分析一下我的持仓股票中国铀业、睿智医药、影石创新、奥比中光、长鑫科技，最近有什么变化？'
const seven = '帮我看一下中国铀业、睿智医药、影石创新、奥比中光、长鑫科技、贝特瑞和腾讯控股，最近有什么变化？'
const { browser, page, enter, button, errors } = await controlBrowser(
  root, { width: 1360, height: 930 }, { installedPhase5: true },
)
const { send, newChat, choose, option } = stockListControls(page, button)
let db
const sessions = () => db.prepare('SELECT DISTINCT session FROM entity_snapshots').all().map(r => r.session)
const receipts = (session) => db.prepare(
  'SELECT id, entity_id, active FROM entity_confirmations WHERE session=? ORDER BY rowid',
).all(session)
const idle = () => page.getByText('正在处理', { exact: true }).first().waitFor({ state: 'hidden' })
const reply = page.getByText('阶段五受控环境，只执行显式验收脚本', { exact: false })
const cases = []

async function scenario(name, prompt, expected, answer) {
  if (cases.length) await newChat()
  const before = sessions()
  await send(prompt)
  await answer()
  if (name !== 'cancel') await reply.first().waitFor()
  await idle()
  const added = sessions().filter(id => !before.includes(id))
  assert.equal(added.length, 1, name)
  const session = added[0]
  const rows = receipts(session)
  assert.deepEqual(rows.map(r => r.entity_id), expected.map(code =>
    (code === '00700' ? 'SEC:HK:' : 'SEC:CN:A:') + code), name)
  assert.ok(rows.every(r => r.active === 1), name)
  if (name === 'five') {
    await send(prompt)
    await reply.nth(1).waitFor()
    await idle()
    assert.deepEqual(receipts(session), rows, '同一对话重复提问不能重复确认')
    assert.equal(sessions().length, before.length + 1)
  }
  cases.push({ name, expected, session: digest(session), receipts: digest(rows) })
  console.log('PASS', name, expected.join('、'))
}

async function selectList(name, prompt, expected) {
  await scenario(name, prompt, expected, async () => {
    for (const [i, code] of expected.entries()) {
      await option(code).waitFor()
      const last = i === expected.length - 1
      if (i === 0 || last) {
        await page.screenshot({ path: join(root, name + (last ? '-last.png' : '-first.png')) })
      }
      await choose(code, last)
    }
  })
}

async function exercise() {
  assert.deepEqual(sessions(), [], '首轮必须使用空的验收实例，不能重放已经提交的问题')
  await selectList('five', five, codes.slice(0, 5))
  await selectList('seven', seven, codes)
  await scenario('skip', '帮我看看股票影石创新、目录异常、腾讯控股，最近有什么变化？',
    ['688775', '00700'], async () => {
      await choose('688775')
      await page.getByText('暂时跳过', { exact: true }).first().click()
      await choose('00700', true)
    })
  await scenario('revise', '帮我看看股票平安、影石创新，最近有什么变化？',
    ['601318', '688775'], async () => {
      await choose('000001')
      await option('688775').waitFor()
      await button('上一题').click()
      await choose('601318')
      await choose('688775', true)
    })
  await scenario('cancel', '帮我看看股票影石创新、奥比中光，最近有什么变化？', [], async () => {
    await choose('688775')
    await option('688322').waitFor()
    const hide = page.getByRole('button', { name: /收起问题面板|关闭问题面板/ }).first()
    if (await hide.isVisible()) {
      await hide.click()
      await button('停止生成').first().click()
    } else {
      await button('放弃整组问题').click()
    }
    await option('688322').waitFor({ state: 'hidden' })
  })
}

async function verifyRestart() {
  const saved = await read(baseline)
  assert.ok(Date.parse(run.startedAt) > Date.parse(saved.startedAt), '需要先重启同一验收实例')
  assert.deepEqual(saved.cases.map(c => c.name), ['five', 'seven', 'skip', 'revise', 'cancel'])
  for (const item of saved.cases) {
    const session = sessions().find(id => digest(id) === item.session)
    assert.ok(session)
    assert.equal(digest(receipts(session)), item.receipts, item.name)
  }
  console.log('PASS 重启后，五组对话的确认编号、证券和状态一致')
}

try {
  await enter()
  db = new DatabaseSync(join(run.instance, 'business.sqlite3'), { readOnly: true })
  if (restart) await verifyRestart()
  else await exercise()
  assert.equal(db.prepare('SELECT COUNT(*) n FROM mandates').get().n, 0)
  assert.deepEqual(errors, [])
  if (!restart) await writeFile(baseline, JSON.stringify({ startedAt: run.startedAt, cases }), {
    flag: 'wx', mode: 0o600,
  })
} finally {
  db?.close()
  await browser.close()
}
