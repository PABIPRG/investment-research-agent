// Keep shared evidence rendering in the existing CI UI regression entry.
import './brief-news-links.test.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accountAmount, accountNote, holdingQuote, shortQuoteTime, type AccountView, type AccountMetric } from '../product/ui/investment/account-model.js'
import type { Position } from '../product/ui/investment/types.js'
const m = (value: number | null, status: AccountMetric['status'] = 'ok', reason = ''): AccountMetric => ({ value, status, reason, currency: 'CNY' })
const empty: AccountView = { fact_version: 0, observed_at: '', missing_codes: [], warnings: [], scope_note: '', holdings_status: 'not_recorded', holdings_count: 0, watchlist_count: 0, market_value: m(0), holding_cost: m(0), daily_pnl: m(0), sources: [] }
test('本地空记录显示零；加载、失败和数据缺口各自表达', () => {
  assert.equal(accountAmount(empty.market_value, false, ''), '0.00')
  assert.equal(accountAmount(empty.market_value, true, ''), '••••')
  assert.equal(accountAmount(undefined, false, ''), '读取中')
  assert.equal(accountAmount(empty.market_value, false, 'offline'), '读取失败')
  assert.equal(accountAmount({ ...empty.market_value, value: null }, false, ''), '—')
  assert.match(accountNote(empty), /还没有记录持仓/)
  assert.equal(accountNote(empty, '读取失败，请重试'), '读取失败，请重试')
})
test('缺行情、未知成本和旧参考不会被统一写成行情未接入', () => {
  const partial = { ...empty, holdings_status: 'recorded', holdings_count: 1, market_value: m(null, 'unavailable', '行情读取失败'), daily_pnl: m(null, 'unavailable', '当日手工校正过持仓数量，昨收基准待核对') } as AccountView
  assert.match(accountNote(partial), /行情读取失败/)
  assert.match(accountNote(partial), /今日调过持仓，明日恢复日盈亏/)
  assert.match(accountNote({ ...partial, market_value: m(12, 'stale') } as AccountView), /旧行情参考/)
  assert.doesNotMatch(accountNote(empty), /行情未接入|日收益基准缺失/)
  assert.match(shortQuoteTime('2026-12-01T03:30:31Z'), /^\d{2}:\d{2}$|^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/)
})

const stock: Position = {
  ticker: '000001',
  quantity: 100,
  cost_price: 11,
  exchange: 'SZSE',
  asset_type: 'unknown',
  identity_status: 'format_valid',
  instrument_key: null,
  quantity_unit: '股',
}
const fund: Position = {
  ...stock,
  ticker: '513180',
  exchange: 'SSE',
  asset_type: 'fund',
  quantity_unit: '份',
  identity_status: 'verified',
  instrument_key: 'SSE:513180',
  entity_id: 'FUND:CN:513180',
  identity_version: 'v2',
}
const source = {
  code: stock.ticker,
  source: 'fixture',
  as_of: '2026-12-01T03:30:31Z',
  stale: false,
  price: 12.3,
  pct_change: 2.5,
}
const fundSource = {
  ...source,
  code: fund.ticker,
  instrument_key: fund.instrument_key,
  entity_id: fund.entity_id,
  identity_version: fund.identity_version,
  price: 1.237,
  pct_change: -1.04,
}
const snapshot: AccountView = {
  ...empty,
  fact_version: 7,
  quote_status: 'ok',
  sources: [fundSource, source],
}

test('行内报价按证券身份取值，沿用股票两位、场内基金三位和涨红跌绿口径', () => {
  const price = holdingQuote(stock, 7, snapshot)
  assert.equal(price.price, '12.30')
  assert.equal(price.change, '+2.50%')
  assert.equal(price.direction, 'rise')
  assert.equal(price.status, shortQuoteTime(source.as_of))
  const etf = holdingQuote(fund, 7, snapshot)
  assert.equal(etf.price, '1.237')
  assert.equal(etf.change, '-1.04%')
  assert.equal(etf.direction, 'fall')
  for (const pct_change of [-0.004, 0, 0.004]) {
    const flat = holdingQuote(stock, 7, { ...snapshot, sources: [{ ...source, pct_change }] })
    assert.equal(flat.change, '0.00%')
    assert.equal(flat.direction, undefined)
  }
})

test('版本错位、同码不同证券、身份版本变化、重复和缺失记录拒绝展示旧价格', () => {
  assert.match(holdingQuote(fund, 8, snapshot).status, /待同步/)
  assert.equal(holdingQuote(fund, 8, snapshot).price, '—')
  for (const patch of [
    { instrument_key: 'SZSE:513180' },
    { instrument_key: null },
    { identity_version: 'v1' },
    { entity_id: 'INDEX:513180' },
  ]) {
    const quote = holdingQuote(fund, 7, { ...snapshot, sources: [{ ...fundSource, ...patch }] })
    assert.equal(quote.price, '—')
    assert.equal(quote.change, undefined)
  }
  for (const sources of [
    [],
    [source, source],
    [{ ...source, price: 0 }],
    [{ ...source, price: NaN }],
    [{ ...source, instrument_key: 'SSE:000001' }],
    [{ ...source, as_of: '' }],
    [{ code: stock.ticker, as_of: source.as_of, source: 'legacy', stale: false }],
  ]) {
    assert.equal(holdingQuote(stock, 7, { ...snapshot, sources }).price, '—')
  }
})

test('加载、读取失败、缺报、超限、无昨收和过期报价分别呈现', () => {
  assert.match(holdingQuote(stock, 7, undefined).status, /读取中/)
  assert.match(holdingQuote(stock, 7, snapshot, 'offline').status, /读取失败/)
  assert.equal(holdingQuote(stock, 7, snapshot, 'offline').price, '—')
  assert.match(holdingQuote(stock, 7, { ...snapshot, quote_status: 'error' }).status, /读取失败/)
  assert.match(holdingQuote(stock, 7, { ...snapshot, quote_status: 'limit' }).status, /上限/)
  assert.match(holdingQuote(stock, 7, { ...snapshot, sources: [fundSource] }).status, /暂无报价/)
  const quote = holdingQuote(stock, 7, {
    ...snapshot,
    sources: [{ ...source, pct_change: null, stale: true }],
  })
  assert.equal(quote.price, '12.30')
  assert.match(quote.change!, /昨收/)
  assert.equal(quote.direction, undefined)
  assert.match(quote.status, /过期/)
  assert.ok(quote.status.includes(shortQuoteTime(source.as_of)))
})

test('空批次与无法确认时间、时效或身份的响应不能回显残留价格', () => {
  for (const quote_status of ['empty', 'not_requested'] as const)
    assert.equal(holdingQuote(stock, 7, { ...snapshot, quote_status }).price, '—')
  for (const invalid of [{ as_of: null }, { stale: null }, { stale: undefined }]) {
    const response = { ...snapshot, sources: [{ ...source, ...invalid }] } as unknown as AccountView
    assert.equal(holdingQuote(stock, 7, response).price, '—')
  }
  assert.equal(holdingQuote({ ...stock, identity_status: 'verified' }, 7, snapshot).price, '—')
  const quote_as_of = '2026-10-18T02:15:00Z'
  const quote = holdingQuote(stock, 7, {
    ...snapshot,
    sources: [{ ...source, quote_as_of, stale: true }],
  })
  assert.ok(quote.status.includes(shortQuoteTime(quote_as_of)))
})
