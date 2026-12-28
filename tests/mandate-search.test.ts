import assert from 'node:assert/strict'
import test from 'node:test'
import type { MandateView } from '../product/ui/mandates/model.js'
import { mandateList } from '../product/ui/mandates/search.js'

function row(code: string, name: string, goal = '', id = code): MandateView {
  return {
    display_name: name,
    mandate: { mandate_id: id, current_revision: 2, status: 'tracking' },
    generation: 1,
    revision: {
      scope: { entity_id: 'SEC:CN:A:' + code, exchange: 'SSE', operation: 'news' },
      goal,
      basis: {},
      triggers: [{ hook_type: 'market.news_changed' }],
    },
    execution_mode: 'research',
    monitoring: { enabled: true, detail: '等交易日历恢复' },
    executions: [],
    evidence: [],
    baseline: null,
  }
}
function search(items: MandateView[], query: string) {
  return mandateList(items, query, 'all', 'all').rows.map(({ item }) => item.mandate.mandate_id)
}

test('同号股票和指数按交易所区分，代码保留前导零，不从目标里的数字猜证券', () => {
  const index = row('000001', '上证指数', '关注大盘', 'index')
  index.revision.scope.entity_id = 'INDEX:SSE:000001'
  index.revision.basis.entity_confirmation = { identifiers: { index_code: '000001' } }
  const stock = row('000001', '平安银行', '关注银行公告', 'stock')
  stock.revision.scope.exchange = 'SZSE'
  const other = row('600519', '贵州茅台', '对照 000001、000001.SH 和 000001.SZ 的表现')
  const items = [other, index, stock]
  for (const query of ['000001', '  ０００００１ ', '0000'])
    assert.deepEqual(search(items, query), ['index', 'stock'])
  for (const query of ['sh000001', '000001.SH', 'ＳＳＥ：０００００１', '000001 上证'])
    assert.deepEqual(search(items, query), ['index'])
  assert.deepEqual(search(items, '000001.sz'), ['stock'])
  assert.deepEqual(search(items, '000001.hk'), [])
  assert.deepEqual(search(items, '00519'), [])
  assert.deepEqual(search(items, 'SEC:CN:A:600519'), [])
})

test('港股和北交所代码、英文名与组合词都指向对应的证券', () => {
  const hk = row('00700', 'Tencent Holdings', '核对游戏营收')
  hk.revision.scope = { ...hk.revision.scope, entity_id: 'SEC:HK:00700', exchange: 'HKEX' }
  const bj = row('920185', '示例股份', '核对游戏营收')
  bj.revision.scope.exchange = 'BSE'
  for (const q of ['HK00700', '00700.HK', 'ｔｅｎｃｅｎｔ  营收', 'holdINGS 游戏 游戏'])
    assert.deepEqual(search([bj, hk], q), ['00700'])
  assert.deepEqual(search([hk, bj], '920185.bj 营收'), ['920185'])
  assert.deepEqual(search([hk, bj], '北京 00700'), [])
})

test('同一证券保留多条独立委托，可用主题、指标、目标和当前语义条件缩小范围', () => {
  const report = row('600519', '贵州茅台', '核对回款情况', 'report')
  report.revision.scope.operation = 'financial_summary'
  report.revision.scope.metric = '经营活动产生的现金流量净额'
  report.effective_rule = {
    mode: 'condition',
    condition: { type: 'semantic', claim: '客户集中度有变化' },
  }
  const stop = row('600519', '贵州茅台', '关注仓位', 'stop')
  stop.position_risk = { kind: 'stop_loss', basis_cost: 100, resolved_price: 85 }
  const items = [report, stop]
  assert.deepEqual(search(items, '600519'), ['report', 'stop'])
  for (const q of ['茅台 止损', '600519 止损', '茅台止损', '600519止损'])
    assert.deepEqual(search(items, q), ['stop'])
  for (const q of ['茅台 现金流', '茅台现金流', '财务摘要 回款', '回款 客户集中度'])
    assert.deepEqual(search(items, q), ['report'])
  assert.deepEqual(search(items, '回款 止损'), [])
  assert.deepEqual(search(items, '贵州茅台（600519.SH） 止损'), ['stop'])
  assert.deepEqual(search(items, '贵州茅台（000001.SZ） 止损'), [])
  assert.match(mandateList(items, '现金流', 'all', 'all').rows[0].reason!, /指标.*现金流/)
  assert.match(
    mandateList(items, '客户集中度', 'all', 'all').rows[0].reason!,
    /提醒条件.*客户集中度/,
  )
})

test('主体名优先于文字提及，同等匹配下沿用待办优先和接口顺序', () => {
  const exact = row('600001', '茅台')
  exact.mandate.status = 'paused'
  const longer = row('600002', '贵州茅台')
  const mention = row('600003', '示例股份', '对照茅台的公告')
  mention.monitoring.status = 'waiting_for_binding'
  const another = row('600004', '示例银行', '茅台是对比对象')
  const items = [another, mention, longer, exact]
  assert.deepEqual(search(items, '  '), ['600003', '600004', '600002', '600001'])
  assert.deepEqual(search(items, '茅台'), ['600001', '600002', '600003', '600004'])
  assert.deepEqual(
    items.map((i) => i.display_name),
    ['示例银行', '示例股份', '贵州茅台', '茅台'],
  )
})

test('程序核价只按现行阈值匹配，原文的旧数字和相反方向不污染新约定', () => {
  const item = row('688825', '示例科技', '分批补仓，原来高于 35.8 元时提醒我')
  item.execution_mode = 'program_price'
  item.revision.scope.operation = 'market_quote'
  item.effective_rule = {
    mode: 'condition',
    condition: { type: 'numeric', metric: 'price', operator: '<=', threshold: 28.8498 },
  }
  for (const q of ['不高于', '28.8498元', '28.8498', '示例科技 补仓'])
    assert.deepEqual(search([item], q), ['688825'])
  for (const q of ['35.8', '35.8 元', '高于', '低于', '8498', '28.84元'])
    assert.deepEqual(search([item], q), [])
})

test('历史、来源、状态、内部编号、通用提示和占位名均不作为关键词', () => {
  const item = row('600519', '名称待补充', '核对公告', 'MND_private')
  item.effective_rule = {
    mode: 'condition',
    condition: { type: 'semantic', claim: 'notable_change' },
  }
  item.revision.basis.contact_note = '仅应用内'
  item.notifications = [{ text: '历史提醒' }]
  item.source_check = { status: 'blocked', detail: '行情断开' }
  item.executions = [
    {
      execution_id: 'archived',
      mandate_revision: 1,
      result: { summary: '旧约定' },
    } as MandateView['executions'][number],
  ]
  for (const query of [
    'MND_private',
    '交易日历',
    '历史提醒',
    '旧约定',
    '行情断开',
    '待补充',
    '应用内',
    '跟进中',
    '提醒条件待核对',
    'market.news_changed',
    'news',
    '出现有依据的重要变化',
    'notable_change',
  ])
    assert.deepEqual(search([item], query), [])
})

test('查询、处理数和跟进方式统计的范围一致，区分未匹配与被其他筛选隐藏', () => {
  const a = row('600001', '示例光学')
  a.monitoring.status = 'waiting_for_binding'
  const b = row('600002', '示例材料')
  b.mandate.status = 'paused'
  const c = row('600003', '另一家公司')
  c.monitoring.status = 'waiting_for_binding'
  const items = [c, b, a]
  const list = mandateList(items, '示例', 'paused', 'source')
  assert.equal(list.pending, 1)
  assert.equal(list.matched, 2)
  assert.deepEqual(list.statusRows, [b])
  assert.deepEqual(
    list.rows.map((r) => r.item),
    [b],
  )
  const hidden = mandateList(items, '光学', 'all', 'scheduled_delivery')
  assert.equal(hidden.pending, 0)
  assert.equal(hidden.matched, 1)
  assert.equal(hidden.rows.length, 0)
  assert.equal(mandateList(items, '未提及', 'all', 'all').matched, 0)
})
