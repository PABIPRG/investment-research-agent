import test from 'node:test'
import assert from 'node:assert/strict'
import { initialDraft, previewCommand } from '../product/ui/investment/editor-model.js'
import {
  selectionRestriction,
  marketLabel,
  counterNote,
} from '../product/ui/investment/search-model.js'
import { identityLabel, type Security } from '../product/ui/investment/types.js'
import { resolveQuickCandidate } from '../product/ui/strategies/portfolio-quick-pick.js'
import { investmentQuestion } from '../product/chat/investment-tools.js'

const hk: Security = {
  name: 'BYD COMPANY-R',
  code: '81211',
  exchange: 'HKEX',
  type: '股票',
  kind: 'stock',
  entity_id: 'SEC:HK:81211',
  instrument_key: 'HKEX:81211',
  identity_version: 'v1',
  attributes: { currency: 'CNY', counter_codes: ['01211', '81211'], identity_status: 'verified' },
}
const bj: Security = {
  name: '贝特瑞',
  code: '920185',
  exchange: 'BSE',
  type: '股票',
  kind: 'stock',
  entity_id: 'SEC:CN:A:920185',
  instrument_key: 'BSE:920185',
  identity_version: 'v2',
  attributes: { currency: 'CNY', previous_code: '835185', identity_status: 'verified' },
}

test('按使用目的开放京港选择，策略搜索和快捷选择都拒绝', () => {
  for (const item of [bj, hk]) {
    assert.equal(selectionRestriction(item, 'watchlist'), '')
    assert.match(selectionRestriction(item, 'strategy'), /策略/)
    const result = resolveQuickCandidate(
      { ticker: item.code, label: item.name },
      {
        candidates: [item],
        status: 'ok',
        usable_for_confirmation: true,
      },
      '固定篮子',
    )
    assert.equal(result.security, undefined)
    assert.match(result.error!, /策略/)
  }
  assert.equal(selectionRestriction(bj, 'holding'), '')
  assert.match(selectionRestriction(hk, 'trade'), /自选/)
  assert.match(
    selectionRestriction({ ...hk, identity_version: undefined }, 'watchlist'),
    /重新搜索/,
  )
  assert.equal(marketLabel(hk), '香港 · 人民币')
  assert.match(counterNote(hk), /01211/)
  assert.match(counterNote(bj), /835185/)
  assert.equal(
    identityLabel({
      asset_type: 'stock',
      identity_status: 'verified',
      currency: 'CNY',
      exchange: 'HKEX',
    }),
    '股票 · 香港 · 人民币',
  )
})

test('从自选预览传递完整身份，录入成交时不能把港股作为人民币股票', () => {
  const target = { kind: 'watchlist' } as const
  const draft = { ...initialDraft(target), security: hk }
  assert.equal(
    (previewCommand(target, draft, 'key').payload as any).security.instrument_key,
    'HKEX:81211',
  )
  assert.throws(() => previewCommand({ kind: 'trade' }, draft, 'key'), /港股/)
})

test('北交所清零沿用已持有的证券身份，不把空值、数值下溢或新增持仓当作清零', () => {
  const position = {
    ...bj,
    ticker: bj.code,
    identity_status: 'verified',
    quantity: 100,
    cost_price: 20,
  }
  const target = { kind: 'holding', position } as const
  const draft = { ...initialDraft(target), reason: '核对券商余额' }
  for (const quantity of ['0', '0.00', '0e0']) {
    const { payload } = previewCommand(target, { ...draft, quantity }, 'key')
    assert.deepEqual((payload as any).security, {
      entity_id: bj.entity_id,
      instrument_key: bj.instrument_key,
      identity_version: 'v2',
    })
    assert.equal((payload as any).quantity, 0)
    assert.equal((payload as any).cost_price, null)
  }
  for (const quantity of ['', ' ', '1e-999', 'abc', '-1'])
    assert.throws(() => previewCommand(target, { ...draft, quantity }, 'key'), /数量/)
  const clear = { ...draft, quantity: '0' }
  assert.throws(() => previewCommand({ kind: 'holding' }, clear, 'key'), /已有持仓/)
  for (const change of [{ identity_version: 'other' }, { code: '920799' }])
    assert.throws(
      () => previewCommand(target, { ...clear, security: { ...bj, ...change } }, 'key'),
      /持仓/,
    )
  const unknown = {
    ...position,
    name: undefined,
    display_name: '临时名称',
    name_source: 'security_directory',
  }
  const nameless = { ...target, position: unknown }
  assert.equal(
    (previewCommand(nameless, { ...initialDraft(nameless), quantity: '0' }, 'key').payload as any)
      .name,
    bj.code,
  )
})

test('聊天展示清零范围、原股数、确认时间和原因，不显示一笔卖出或清零后的虚构成本', () => {
  const text = investmentQuestion({
    command: 'holding',
    payload: {
      name: bj.name,
      ticker: bj.code,
      quantity: 0,
      effective_at: '2026-12-21T01:30:00Z',
      reason: '核对券商余额',
    },
    before: {
      holdings: [
        {
          ...bj,
          ticker: bj.code,
          quantity: 100,
          quantity_unit: '股',
          cost_price: 20,
          identity_status: 'verified',
        },
      ],
    },
    after: { holdings: [], watchlist: [] },
    impact: { local_clear_notice: '仅校正火火里的持仓，不新增卖出成交，不计算回款或已实现盈亏。' },
  })
  for (const term of [
    '确认清零',
    '贝特瑞（920185）',
    '北交所',
    '100 → 0 股',
    '核对券商余额',
    '不新增卖出成交',
    '2026-12-21 09:30:00',
  ])
    assert.ok(text.includes(term), text)
  assert.doesNotMatch(text, /已发生成交|→ 未知|自动价格提醒/)
})

test('聊天的换码预览展示原代码和监控限制，不承诺创建自动委托', () => {
  const row = {
    ticker: '920799',
    exchange: 'BSE',
    instrument_key: 'BSE:920799',
    asset_type: 'stock',
    identity_status: 'verified',
    quantity: 1000,
  }
  const text = investmentQuestion({
    command: 'trade',
    payload: {
      ticker: '920799',
      name: '艾融软件',
      side: 'buy',
      quantity: 1000,
      fees: 0,
      price: 10,
      traded_at: '2025-09-30T02:00:00Z',
    },
    impact: {
      entry: { ticker: '920799', trade_ticker: '830799' },
      position_risk_impact: ['北交所暂不支持自动价格提醒。'],
    },
    before: { holdings: [], watchlist: [] },
    after: { holdings: [row], watchlist: [] },
  })
  assert.match(text, /830799/)
  assert.match(text, /920799/)
  assert.match(text, /北交所暂不支持/)
  assert.doesNotMatch(text, /BSE:/)
  const start = text.split('\n').slice(0, 6).join('\n')
  assert.match(start, /北交所 · 人民币/)
  assert.match(start, /2025-09-30 10:00:00.*北京时间/)
  assert.match(start, /暂不支持自动价格提醒/)
  assert.equal(text.split('暂不支持自动价格提醒').length, 2)
  assert.doesNotMatch(text, /会按已确认的持仓风险约定更新对应委托/)
})

test('只补旧码成交时仍能核对证券名称和成交所在的北京时间', () => {
  const text = investmentQuestion({
    command: 'trade',
    payload: {
      ticker: '920799',
      side: 'buy',
      quantity: 10,
      price: 1,
      fees: 0,
      traded_at: '2025-09-29T23:10:00Z',
      affects_holdings: false,
    },
    before: { holdings: [], watchlist: [] },
    after: {
      holdings: [],
      watchlist: [],
      trades: [
        {
          ticker: '830799',
          position_ticker: '920799',
          request_id: 'historic',
          quantity_unit: '股',
          display_name: '艾融软件',
          identity_status: 'verified',
          exchange: 'BSE',
          instrument_key: 'BSE:830799',
        },
      ],
    },
    impact: { entry: { ticker: '920799', request_id: 'historic', trade_ticker: '830799' } },
  })
  assert.match(text, /艾融软件（920799）/)
  assert.match(text, /2025-09-30 07:10:00/)
  assert.match(text, /只补成交记录，不调整持仓/)
  assert.doesNotMatch(text, /BSE:|股\/份/)
})
