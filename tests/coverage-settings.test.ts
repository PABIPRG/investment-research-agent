import test from 'node:test'
import assert from 'node:assert/strict'
import type { Target } from '../product/source-agreements.js'
import { recommendedItems } from '../product/ui/data-sources/agreement-model.js'
import { canGrantChat, coverageCell, sourceGroups, sourceWarning } from '../product/ui/data-sources/coverage.js'
import { savedRight, changeRight, commonRight } from '../product/ui/data-sources/scope-editor.js'
import type { Connection, Coverage, Rights, Route } from '../product/ui/data-sources/model.js'

const local: Rights = { query: 'allow', local: 'allow' }
const chat: Rights = { ...local, evidence: 'allow', model: 'allow', session: 'allow' }
function sample(upstream: string, rights: Rights, patch: Partial<Coverage> = {}): Coverage {
  return {
    market: 'HKEX',
    capability: 'announcements',
    upstream,
    rights,
    sample_id: upstream,
    sample: '01211',
    test_state: 'allow',
    upstream_enabled: true,
    ...patch,
  }
}
function source(connection_id: string, coverage: Coverage[], patch: Partial<Connection> = {}) {
  return {
    connection_id,
    coverage,
    enabled: true,
    configured: true,
    scope: {},
    scope_status: 'active',
    rights: local,
    checks: [],
    ...patch,
  } as Connection
}
const hk = sample('cninfo', chat)
const cn = sample('cninfo', local, { market: 'CN' })
const other = sample('cninfo', { query: 'unknown', local: 'unknown' })
const route = (mode: Route['mode'], ...connections: string[]): Route => ({
  market: 'HKEX',
  capability: 'announcements',
  revision: 1,
  mode,
  connections,
})
const cell = (connections: Connection[], ...routes: Route[]) =>
  coverageCell({ connections, routes }, 'HKEX', 'announcements')

test('shared sources count connections once, including disabled connections, not market rows', () => {
  const direct = source('cninfo', [cn, hk], { enabled: false })
  const shared = source('akshare', [{ ...cn, upstream_enabled: false }, sample('sina', local)], {
    adapter_id: 'akshare',
  })
  const upstreams = ['sina', 'cninfo', 'unused'].map((upstream) => ({
    upstream,
    enabled: true,
    revision: 1,
  }))
  const groups = sourceGroups({ connections: [direct, shared], upstreams })
  assert.deepEqual(
    groups.map(({ row, accounts }) => [row.upstream, accounts.length]),
    [
      ['cninfo', 2],
      ['sina', 1],
    ],
  )
  assert.equal(sourceWarning(shared, upstreams), '巨潮资讯连接已停用')
  upstreams[1].enabled = false
  assert.equal(sourceWarning(shared, upstreams), '已屏蔽巨潮资讯')
  assert.equal(sourceWarning(direct, upstreams), undefined)
  upstreams[0].enabled = false
  assert.equal(sourceWarning(shared, upstreams), '已屏蔽新浪、巨潮资讯')
  assert.equal(sourceWarning(source('other', [sample('tencent', local)]), upstreams), undefined)
})

test('a saved block can be lifted even after the last related service disappears', () => {
  const row = { upstream: 'sina', enabled: false, revision: 7 }
  const upstreams = [row, { upstream: 'tencent', enabled: true, revision: 12 }]
  const groups = sourceGroups({ connections: [], upstreams })
  assert.deepEqual(
    groups.map((group) => [group.row, group.accounts]),
    [[row, []]],
  )
  const c = source('a', [sample('sina', local)], { enabled: false })
  assert.equal(sourceGroups({ connections: [c], upstreams })[0].accounts.length, 1)
  assert.equal(sourceWarning(c, upstreams), undefined)
})

test('coverage reads an exact market, never combining local access and chat rights from different sources', () => {
  const unsafe = source('a', [cn, sample('cninfo', { ...chat, query: 'deny' })])
  const limited = source('b', [sample('reader', local)])
  assert.equal(cell([source('c', [cn])]).label, '未接入')
  assert.equal(cell([unsafe, limited]).label, '仅本地')
  assert.equal(cell([source('a', [hk]), limited]).label, '允许对话')
  for (const scope of [{ recipients: ['a'] }, { expires_at: 5000000000 }])
    assert.equal(cell([source('a', [hk], { scope })]).label, '仅本地')
})

test('a field whitelist blocks unscoped reads, but can still allow a local snapshot', () => {
  const snapshot = sample('tencent', chat, { capability: 'quote_snapshot' })
  const quote = (fields: string[]) =>
    coverageCell(
      { connections: [source('q', [snapshot], { scope: { fields } })], routes: [] },
      'HKEX',
      'quote_snapshot',
    )
  for (const fields of [[], ['title'], ['price', 'as_of']])
    assert.equal(cell([source('a', [hk], { scope: { fields } })]).label, '字段受限')
  assert.equal(quote(['price']).label, '字段受限')
  assert.equal(quote(['as_of']).label, '字段受限')
  assert.equal(quote(['as_of', 'price']).label, '仅本地')
})

test('updating the A-share universe needs both markets on the same directory connection', () => {
  const allow: Rights = { ...local, batch: 'allow', retain: 'allow', evidence: 'allow' }
  const universe = (market: string, rights: Rights) =>
    sample('eastmoney', rights, { market, capability: 'company_universe' })
  const get = (market: string, cn: Rights, bse: Rights) =>
    coverageCell(
      {
        connections: [source('directory', [universe('CN', cn), universe('BSE', bse)])],
        routes: [],
      },
      market,
      'company_universe',
    )
  assert.equal(get('CN', local, local).label, '待设置')
  assert.equal(get('CN', allow, local).label, '待北交所')
  assert.equal(get('BSE', local, allow).label, '待沪深')
  for (const key of ['query', 'local', 'batch', 'retain', 'evidence']) {
    assert.equal(get('CN', { ...allow, [key]: 'deny' }, allow).label, '已禁止')
    assert.equal(get('BSE', allow, { ...allow, [key]: 'unknown' }).label, '待设置')
  }
  assert.equal(get('CN', { ...allow, ...chat }, allow).label, '允许更新')
  assert.equal(get('BSE', allow, allow).label, '允许更新')
})

test('an existing only restriction cannot be hidden or silently bypassed', () => {
  const usable = source('b', [hk])
  const offline = source('a', [hk], { enabled: false })
  assert.equal(cell([offline, usable], route('only', 'a')).label, '已停用')
  assert.equal(cell([offline, usable], route('prefer', 'a')).label, '允许对话')
  const missing = cell([usable], route('only', 'gone'))
  assert.equal(missing.label, '需改偏好')
  assert.ok(missing.showRouting)
  assert.ok(cell([usable], route('prefer', 'b')).showRouting)
  assert.equal(cell([usable], route('auto')).showRouting, false)
  assert.equal(cell([source('b', [hk, sample('two', local)])]).showRouting, false)
  assert.equal(cell([offline, usable]).showRouting, true)
})

test('permissions, detection and setup have separate results even for a previously verified sample', () => {
  const checks = [
    { ...hk, status: 'verified', checked_at: '2026-12-23', details: { sample: '01211' } },
  ]
  const verified = source('a', [other], { checks })
  assert.equal(cell([verified]).label, '待设置')
  assert.equal(cell([verified, source('b', [hk])]).rows[1].check, undefined)
  assert.equal(cell([source('a', [hk], { scope_status: 'expired', checks })]).label, '已过期')
  assert.equal(cell([source('a', [hk], { configured: false, enabled: false })]).label, '待配置')
  assert.equal(cell([source('a', [{ ...hk, upstream_enabled: false }])]).label, '已停用')
  assert.equal(cell([source('b', [{ ...hk, test_state: 'deny' }])]).label, '允许对话')
  assert.equal(cell([source('b', [{ ...hk, rights: { ...chat, local: 'deny' } }])]).label, '已禁止')
})

test('fund and keyword services cannot stand in for the mainland stock directory', () => {
  const directory = (upstream: string, enabled = true) =>
    sample(
      upstream,
      { ...local, directory: 'allow' },
      {
        market: 'CN',
        capability: 'security_directory',
        upstream_enabled: enabled,
      },
    )
  const get = (on: boolean) =>
    coverageCell(
      {
        connections: [
          source('directory', [
            directory('mainland', on),
            directory('eastmoney'),
            directory('tencent'),
          ]),
        ],
        routes: [],
      },
      'CN',
      'security_directory',
    )
  assert.equal(get(false).label, '部分可用')
  assert.equal(get(true).label, '允许匹配')
  assert.equal(get(true).showRouting, false)
})

test('saved permissions use server results, not a guess based on the editor selection', () => {
  const account = source('a', [cn, other])
  assert.equal(commonRight(account.scope, [cn, other], 'query'), '')
  assert.equal(savedRight(account, [cn, other], 'query'), 'mixed')
  assert.equal(savedRight(account, ['default'], 'query'), 'allow')
  assert.equal(savedRight(account, [other], 'query'), 'unknown')
  const hold = changeRight(account.scope, [cn], 'query', 'unknown')
  assert.equal(commonRight(hold, [cn], 'query'), 'unknown')
  assert.equal(savedRight(account, [cn], 'query'), 'allow')
  assert.equal(commonRight(changeRight(hold, [cn], 'query', ''), [cn], 'query'), '')
  const denied = sample('cninfo', { query: 'deny' })
  assert.equal(savedRight(source('a', [denied]), [denied], 'query'), 'deny')
  assert.deepEqual(account.scope, {})
})

test('对话授权入口只出现在当前偏好、范围与用途都允许的实际来源上', () => {
  const row = sample('sina', local)
  const a = source('a', [row, hk])
  const options = cell([a]).rows
  assert.deepEqual(options.map(canGrantChat), [true, false])
  assert.equal(canGrantChat(cell([a], route('only', 'b')).rows[0]), false)
  for (const scope of [{ fields: [] }, { expires_at: 10 }, { recipients: [] }, { basis: 'contract' }]) {
    assert.equal(canGrantChat(cell([{ ...a, scope }]).rows[0]), false)
  }
  for (const patch of [
    { enabled: false }, { configured: false }, {scope_status: 'restored'},
    { coverage: [sample('sina', { ...local, model: 'deny' })] },
    { coverage: [sample('sina', local, { upstream_enabled: false })] },
  ]) assert.equal(canGrantChat(cell([{ ...a, ...patch }]).rows[0]), false)
  for (const capability of ['security_directory', 'company_universe']) {
    assert.equal(canGrantChat({ ...options[0], target: { ...row, capability } }), false)
  }
})

test('失效的非零版约定可恢复，只预览当前列表选中的策略，状态变化时重新核对', () => {
  const row = {
    kind: 'strategy', key: 'strategy/a', version: 'current', agreement_version: 4,
    state: 'tracking', status: 'waiting_for_binding', detail: {}, recommendation: {ready:true}, issue: {recover:'bind'},
  } as Target
  const fresh = { ...row, key:'strategy/b', version:'new', agreement_version:0 }
  const rows = [row, fresh, {...row, key:'strategy/hidden'}]
  assert.deepEqual(recommendedItems(rows,[row.key]), [{target:row.key,version:row.version}])
  assert.deepEqual(recommendedItems(rows,[fresh.key,row.key]), [
    {target:fresh.key,version:fresh.version}, {target:row.key,version:row.version},
  ])
  for (const patch of [
    {state:'paused'}, {issue:{recover:'configure'}}, {status:'ready'}, {detail:{history_only:true}},
    {status:'blocked'}, {recommendation:{ready:false}},
  ]) assert.equal(recommendedItems([fresh, {...row,...patch} as Target], [row.key,fresh.key]), undefined)
  assert.equal(recommendedItems([fresh], [row.key,fresh.key]), undefined)
})
