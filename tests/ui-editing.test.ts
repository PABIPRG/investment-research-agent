import test from 'node:test'
import assert from 'node:assert/strict'
import {
  extractBarkKey,
  extractWecomKey,
  hasNotificationChanges,
  notificationDraft,
  notificationPatch,
  notificationIssue,
} from '../product/ui/notifications/editor-model.js'
import { channelPresentations } from '../product/ui/notifications/channel-presentation.js'
import {
  effectiveEmailSecurity,
  matchEmailPresetByAddress,
  matchEmailPresetByHost,
} from '../product/ui/notifications/email-presets.js'
import { initialDraft, previewCommand } from '../product/ui/investment/editor-model.js'
import {
  canRetrySearch,
  selectableSecurities,
  searchMessage,
} from '../product/ui/investment/search-model.js'
import { arrivalItem, arrivalStatus } from '../product/ui/shell/arrival-model.js'
import type { Config } from '../product/ui/notifications/model.js'
import type { MandateView } from '../product/ui/mandates/model.js'
import { identityLabel, quantityUnit } from '../product/ui/investment/types.js'
import {
  filterQuickItems,
  isNonStockItem,
  resolveQuickCandidate,
  toQuickItems,
} from '../product/ui/strategies/portfolio-quick-pick.js'
test('已核实证券展示类型与市场，未核实不展示身份待核实', () => {
  assert.equal(
    identityLabel({ identity_status: 'verified', asset_type: 'fund', exchange: 'SSE' }),
    '基金 · 沪市',
  )
  assert.equal(
    identityLabel({ identity_status: 'verified', asset_type: 'stock', exchange: 'SZSE' }),
    '股票 · 深市',
  )
  assert.equal(identityLabel({ identity_status: 'unverified' }), '')
  assert.equal(identityLabel({}), '')
})
test('股票和场内基金单位贯穿新建表单及服务端投影', () => {
  assert.equal(quantityUnit({ code: '513130' }), '份')
  assert.equal(quantityUnit({ code: '159740' }), '份')
  assert.equal(quantityUnit({ ticker: '600519' }), '股')
  assert.equal(quantityUnit({ ticker: '600519', quantity_unit: '份' }), '份')
})
const config: Config = {
  revision: 7,
  enabled: true,
  channels: ['app', 'email'],
  timezone: 'Asia/Shanghai',
  quiet_hours: { start: '22:00', end: '08:00' },
  external_status: '',
  external: {
    email: {
      configured: true,
      secret_saved: { password: true },
      host: 'mail.example.test',
      port: 587,
    },
  },
}
test('渠道编辑只提交当前渠道；静默编辑不携带渠道凭据', () => {
  const d = notificationDraft(config, 'email')
  d.external.password = 'fixture-only'
  d.start = '00:00'
  const patch = notificationPatch(config, 'email', d)
  assert.deepEqual(Object.keys(patch.external), ['email'])
  assert.deepEqual(patch.quiet_hours, config.quiet_hours)
  assert.equal(patch.expected_revision, 7)
  const schedule = notificationPatch(config, 'schedule', { ...d, start: '21:00' })
  assert.deepEqual(schedule.external, {})
  assert.equal(schedule.quiet_hours?.start, '21:00')
  assert.deepEqual(schedule.channels, config.channels)
  assert.equal(notificationDraft(config, 'email').external.password, '')
})
test('清除渠道配置同时撤销该渠道启用，保留其他渠道', () => {
  const draft = notificationDraft(config, 'email')
  draft.external = { clear: true }
  const patch = notificationPatch(config, 'email', draft)
  assert.deepEqual(patch.channels, ['app'])
  assert.deepEqual(patch.external, { email: { clear: true } })
})
test('证券搜索过期及失败均不可供选择，失败不伪装未找到', () => {
  const candidates = [{ code: '600519', name: '合成证券' }]
  for (const status of ['stale', 'unavailable', 'empty'] as const) {
    const result = { status, usable_for_confirmation: false, candidates }
    assert.deepEqual(selectableSecurities(result), [])
    assert.ok(searchMessage(result))
    assert.equal(canRetrySearch(result), status !== 'empty')
  }
  assert.deepEqual(
    selectableSecurities({ status: 'ok', usable_for_confirmation: true, candidates }),
    candidates,
  )
  assert.equal(
    canRetrySearch({ status: 'ok', usable_for_confirmation: true, candidates }),
    false,
  )
})
test('部分来源失败逐候选核验，有可用候选时不打扰用户，无可用候选时提示重试', () => {
  const stock = { code: '000001', name: '银行', entity_id: 'SEC:CN:A:000001', kind: 'stock' as const, usable_for_confirmation: true, expires_at: Date.now() / 1000 + 60 }
  const index = { ...stock, name: '上证指数', entity_id: 'INDEX:SSE:000001', kind: 'index' as const }
  const stale = { ...stock, code: '600519', expires_at: Date.now() / 1000 - 1 }
  const result = { status: 'ok' as const, coverage: 'partial' as const, usable_for_confirmation: true, candidates: [stock, index, stale, { ...stock, usable_for_confirmation: false }] }
  assert.deepEqual(selectableSecurities(result), [stock, index])
  assert.equal(searchMessage(result), '')
  assert.equal(canRetrySearch(result), false)
  const partialEmpty = { status: 'ok' as const, coverage: 'partial' as const, usable_for_confirmation: true, candidates: [stale] }
  assert.deepEqual(selectableSecurities(partialEmpty), [])
  assert.match(searchMessage(partialEmpty), /部分来源/)
  assert.equal(canRetrySearch(partialEmpty), true)
})
test('证券未选择不能预览；修改词导致清除选择后旧证券不能提交', () => {
  const target = { kind: 'holding' as const }
  const draft = initialDraft(target)
  assert.throws(() => previewCommand(target, draft, 'test'), /选择证券/)
  draft.security = { code: '600519', name: '合成证券' }
  draft.quantity = '100'
  draft.price = ''
  assert.deepEqual(
    (previewCommand(target, draft, 'test').payload as { cost_price: number | null }).cost_price,
    null,
  )
  draft.security = undefined
  assert.throws(() => previewCommand(target, draft, 'test'), /选择证券/)
})
test('未知判断不生成待决定；正常跟进不会掩盖失败', () => {
  const base = {
    mandate: { mandate_id: 'a', status: 'tracking' },
    baseline: { summary: '基准' },
    executions: [],
    decisions: [{ condition_result: 'unknown' }],
  } as unknown as MandateView
  assert.match(arrivalStatus(base).detail, /不需要你立即操作/)
  const failed = {
    ...base,
    mandate: { ...base.mandate, mandate_id: 'b' },
    executions: [{ execution_id: 'e', status: 'failed' }] as MandateView['executions'],
  }
  assert.equal(arrivalItem([base, failed])?.item.mandate.mandate_id, 'b')
  assert.equal(arrivalItem([{ ...base, mandate: { ...base.mandate, status: 'ended' } }]), undefined)
})

test('最后一个渠道不能关闭，未接入持续发现不承诺自动跟进', () => {
  const only = { ...config, channels: ['app'] }
  const draft = notificationDraft(only, 'app')
  draft.channelEnabled = false
  assert.match(notificationIssue(only, 'app', draft), /总开关/)
  const view = {
    mandate: { status: 'tracking' },
    baseline: { summary: '基准' },
    executions: [],
    monitoring: { enabled: false, detail: '未接入' },
  } as unknown as MandateView
  assert.match(arrivalStatus(view).detail, /不会自动发现/)
})

test('Bark 默认只从官方推送网址提取设备密钥，保留其他渠道且不回填密钥', () => {
  const draft = notificationDraft(config, 'bark')
  const card = channelPresentations(config).find((item) => item.key === 'bark')!
  assert.equal(card.testable, false)
  assert.equal(card.configured, false)
  draft.channelEnabled = true
  assert.match(notificationIssue(config, 'bark', draft), /设备密钥/)
  draft.external.device_key = 'https://api.day.app/example_Bark-Key/标题/正文?url=other'
  assert.match(notificationIssue(config, 'bark', draft), /提取/)
  assert.equal(extractBarkKey(draft.external.device_key), 'example_Bark-Key')
  for (const value of [
    'https://api.day.app.example.org/someKey',
    'http://api.day.app/someKey',
    'https://api.day.app/push',
    'https://user@api.day.app/someKey',
    'https://api.day.app/bad%2Fkey',
    'someKey',
  ]) {
    assert.equal(extractBarkKey(value), null)
  }
  draft.external.device_key = 'example_Bark-Key'
  assert.equal(notificationIssue(config, 'bark', draft), '')
  const patch = notificationPatch(config, 'bark', draft)
  assert.deepEqual(patch.channels, [...config.channels, 'bark'])
  assert.deepEqual(patch.external, { bark: { device_key: 'example_Bark-Key' } })
  const saved = {
    ...config,
    channels: patch.channels,
    external: { bark: { configured: true, secret_saved: { device_key: true } } },
  }
  const reopened = notificationDraft(saved, 'bark')
  assert.equal(reopened.external.device_key, '')
  assert.equal(notificationIssue(saved, 'bark', reopened), '')
  assert.equal(hasNotificationChanges(saved, 'bark', reopened), false)
  assert.ok(channelPresentations(saved).find((item) => item.key === 'bark')?.testable)
  reopened.external = { clear: true }
  assert.deepEqual(notificationPatch(saved, 'bark', reopened).channels, config.channels)
})

test('Bark 自建链接只提取当前服务下的设备密钥，忽略消息与参数', () => {
  const base = 'https://bark.example.org:8443/notify/'
  assert.equal(extractBarkKey(base + 'ab-123/标题/正文?group=sample', base), 'ab-123')
  for (const link of [
    'https://bark.example.org/notify/other',
    'https://bark.example.org:8443/notify-new/other',
    'https://user@bark.example.org:8443/notify/other',
    'https://other.example.org:8443/notify/other',
    'https://bark.example.org:8443/other/../notify/other',
    base + 'old/%2e%2e/other',
    base + 'push',
    base + 'x%2Fy',
  ]) {
    assert.equal(extractBarkKey(link, base), null)
  }
})

test('Bark 分组可单独修改和清空，不重复提交设备凭据或把回访状态写为地址', () => {
  const saved = {
    ...config,
    channels: [...config.channels, 'bark'],
    external: {
      bark: {
        configured: true,
        secret_saved: { device_key: true },
        group: '火火 · 我的提醒',
        return_link_available: true,
      },
    },
  }
  const draft = notificationDraft(saved, 'bark')
  const patch = () => notificationPatch(saved, 'bark', draft).external.bark
  assert.equal(draft.external.group, saved.external.bark.group)
  assert.equal(draft.external.device_key, '')
  draft.external.group = '  火火 · 我的提醒 '
  assert.deepEqual(patch(), {})
  assert.equal(hasNotificationChanges(saved, 'bark', draft), false)
  draft.external.group = ' 关注 📈 '
  assert.deepEqual(patch(), { group: '关注 📈' })
  assert.equal(notificationIssue(saved, 'bark', draft), '')
  for (const bad of ['a\nb', 'a\tb', 'a\u2028b', '火'.repeat(65)]) {
    draft.external.group = bad
    assert.match(notificationIssue(saved, 'bark', draft), /分组/)
  }
  draft.external.group = ' '
  assert.equal(hasNotificationChanges(saved, 'bark', draft), true)
  assert.deepEqual(patch(), { group: '' })
})

test('Bark 自建地址、Basic 认证和加密都需完整，已存凭据不会流到其他目标', () => {
  const draft = notificationDraft(config, 'bark')
  draft.channelEnabled = true
  const issue = () => notificationIssue(config, 'bark', draft)
  Object.assign(draft.external, { server: 'custom', device_key: 'synthetic-key' })
  for (const value of [
    '',
    'http://example.org',
    'https://127.0.0.1',
    'https://api.day.app',
    'https://u:p@example.org',
    'https://example.org?token=bad',
  ]) {
    draft.external.server_url = value
    assert.match(issue(), /地址|官方/)
  }
  draft.external.server_url = 'https://bark.example.org/prefix'
  draft.external.auth = 'basic'
  assert.match(issue(), /用户名/)
  draft.external.auth_username = 'user'
  assert.match(issue(), /密码/)
  draft.external.auth_password = 'synthetic:password'
  draft.external.encryption = 'aes-256-gcm'
  assert.match(issue(), /32/)
  draft.external.encryption_key = '密'.repeat(32)
  assert.match(issue(), /ASCII/)
  draft.external.encryption_key = 'x'.repeat(32)
  draft.external.group = '投研'
  assert.equal(issue(), '')
  const patch = notificationPatch(config, 'bark', draft)
  assert.deepEqual(patch.external.bark, draft.external)
  const saved = {
    ...config,
    channels: patch.channels,
    external: {
      bark: {
        configured: true,
        server: 'custom',
        auth: 'basic',
        encryption: 'aes-256-gcm',
        secret_saved: {
          device_key: true,
          server_url: true,
          auth_username: true,
          auth_password: true,
          encryption_key: true,
        },
      },
    },
  }
  const reopened = notificationDraft(saved, 'bark')
  for (const key of Object.keys(saved.external.bark.secret_saved))
    assert.equal(reopened.external[key], '')
  assert.equal(notificationIssue(saved, 'bark', reopened), '')
  assert.equal(hasNotificationChanges(saved, 'bark', reopened), false)
  assert.deepEqual(notificationPatch(saved, 'bark', reopened).external, { bark: {} })
  const card = channelPresentations(saved).find((item) => item.key === 'bark')!
  assert.match(card.detail!, /自建.*AES-256-GCM/)
  reopened.external.server_url = 'https://other.example.org'
  assert.match(notificationIssue(saved, 'bark', reopened), /设备密钥/)
  reopened.external.device_key = 'other'
  assert.match(notificationIssue(saved, 'bark', reopened), /用户名/)
  reopened.external.auth = 'none'
  assert.match(notificationIssue(saved, 'bark', reopened), /加密密钥/)
  reopened.external.encryption = 'none'
  assert.equal(notificationIssue(saved, 'bark', reopened), '')
  assert.deepEqual(notificationPatch(saved, 'bark', reopened).external.bark, {
    server_url: 'https://other.example.org',
    device_key: 'other',
    auth: 'none',
    encryption: 'none',
  })
})

test('通知渠道卡片投影与配置前端校验符合后端契约', () => {
  const rich: Config = {
    ...config,
    enabled: false,
    channels: ['app', 'email'],
    external: {
      wecom: { configured: true, secret_saved: { key: true } },
      serverchan: { configured: false, secret_saved: { sendkey: false } },
      email: {
        configured: true,
        secret_saved: { password: true },
        host: 'smtp.example.test',
        port: 587,
        sender: 'bot@example.test',
        destination: 'me@example.test',
      },
    },
  }
  const cards = channelPresentations(rich)
  const wecom = cards.find((c) => c.key === 'wecom')!
  const email = cards.find((c) => c.key === 'email')!
  assert.equal(wecom.statusLabel, '已配置 · 未启用')
  assert.equal(email.statusLabel, '已启用')
  assert.match(email.summary, /me@example\.test/)
  assert.match(email.detail || '', /smtp\.example\.test:587/)
  assert.equal(email.testable, false)
  assert.match(email.testDisabledReason || '', /总开关/)

  assert.equal(
    extractWecomKey('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc_123-XYZ'),
    'abc_123-XYZ',
  )
  assert.equal(extractWecomKey('abc_123-XYZ'), null)

  const wecomDraft = notificationDraft(rich, 'wecom')
  assert.equal(hasNotificationChanges(rich, 'wecom', wecomDraft), false)
  wecomDraft.external.key = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'
  assert.match(notificationIssue(rich, 'wecom', wecomDraft), /不要填写完整网址/)
  wecomDraft.external.key = 'abc'
  assert.equal(notificationIssue(rich, 'wecom', wecomDraft), '')
  assert.equal(hasNotificationChanges(rich, 'wecom', wecomDraft), true)

  const emptyEmail: Config = {
    ...config,
    channels: ['app'],
    external: { email: { configured: false, secret_saved: { password: false } } },
  }
  const emailDraft = notificationDraft(emptyEmail, 'email')
  emailDraft.channelEnabled = true
  assert.match(notificationIssue(emptyEmail, 'email', emailDraft), /SMTP 主机/)
  emailDraft.external.host = 'smtp.example.test'
  emailDraft.external.port = ''
  assert.match(notificationIssue(emptyEmail, 'email', emailDraft), /1～65535/)
  emailDraft.external.port = '587'
  emailDraft.external.sender = 'bad-email'
  assert.match(notificationIssue(emptyEmail, 'email', emailDraft), /发件邮箱格式无效/)
  emailDraft.external.sender = 'bot@example.test'
  emailDraft.external.destination = 'me@example.test'
  emailDraft.external.username = 'bot'
  assert.match(notificationIssue(emptyEmail, 'email', emailDraft), /密码/)
  emailDraft.external.password = 'secret'
  assert.equal(notificationIssue(emptyEmail, 'email', emailDraft), '')
  assert.equal(notificationPatch(emptyEmail, 'email', emailDraft).external.email?.port, 587)
  assert.equal(notificationPatch(emptyEmail, 'email', emailDraft).external.email?.security, 'auto')
})

test('主流邮箱预设按域名和主机匹配，自动推导 465 SSL 与 587 STARTTLS', () => {
  const n163 = matchEmailPresetByAddress('User@163.com')
  assert.equal(n163?.host, 'smtp.163.com')
  assert.equal(n163?.port, 465)
  assert.equal(n163?.security, 'ssl')

  const qq = matchEmailPresetByAddress('a@foxmail.com')
  assert.equal(qq?.host, 'smtp.qq.com')
  assert.equal(qq?.port, 465)

  const gmail = matchEmailPresetByAddress('a@gmail.com')
  assert.equal(gmail?.host, 'smtp.gmail.com')
  assert.equal(gmail?.port, 587)
  assert.equal(gmail?.security, 'starttls')

  assert.equal(matchEmailPresetByAddress('a@custom-domain.example'), undefined)
  assert.equal(matchEmailPresetByHost('smtp.163.com')?.id, '163')

  assert.equal(effectiveEmailSecurity(465, 'auto'), 'ssl')
  assert.equal(effectiveEmailSecurity(587, 'auto'), 'starttls')
  assert.equal(effectiveEmailSecurity(465, 'starttls'), 'starttls')
  assert.equal(effectiveEmailSecurity(2525, 'ssl'), 'ssl')

  const draft = notificationDraft(config, 'email')
  assert.equal(hasNotificationChanges(config, 'email', draft), false)
  draft.external.security = 'ssl'
  assert.equal(hasNotificationChanges(config, 'email', draft), true)
})

test('行内成交入口不把持仓数量和成本冒充成交值', () => {
  const position = {
    ticker: '000001',
    name: '合成证券',
    quantity: 200,
    cost_price: 12,
  } as import('../product/ui/investment/types.js').Position
  const draft = initialDraft({ kind: 'trade', position })
  assert.equal(draft.security?.name, '合成证券')
  assert.equal(draft.quantity, '')
  assert.equal(draft.price, '')
  const correction = initialDraft({ kind: 'holding', position })
  assert.equal(correction.quantity, '200')
  assert.equal(correction.price, '12')
})

test('成交使用已选名称，已有只读展示名称可进入编辑器', () => {
  const target = { kind: 'trade' as const }
  const draft = {
    ...initialDraft(target),
    security: { code: '000001', name: '合成银行' },
    quantity: '200',
    price: '11.18',
    fees: '5',
  }
  const command = previewCommand(target, draft, 'name-trade')
  assert.equal((command.payload as any).name, '合成银行')
  assert.equal(
    initialDraft({
      kind: 'holding',
      position: { ticker: '000001', quantity: 200, cost_price: 11.205, display_name: '目录银行' },
    }).security?.name,
    '目录银行',
  )
})

test('完整证券引用贯穿新建与行内编辑，不提交来源类型作为可信字段', () => {
  const security = { code: '513180', name: '合成ETF', entity_id: 'FUND:513180', instrument_key: 'SSE:513180', identity_version: 'v1' }
  const target = { kind: 'holding' as const }
  const draft = { ...initialDraft(target), security, quantity: '100', price: '1' }
  const ref = { entity_id: security.entity_id, instrument_key: security.instrument_key, identity_version: 'v1' }
  assert.deepEqual((previewCommand(target, draft, 'test').payload as any).security, ref)
  const row = { ...security, ticker: security.code, quantity: 100, cost_price: 1 }
  const editing = initialDraft({ kind: 'trade', position: row })
  assert.equal(editing.security?.instrument_key, security.instrument_key)
  editing.quantity = '10'; editing.price = '2'
  assert.deepEqual((previewCommand({ kind: 'trade' }, editing, 'test').payload as any).security, ref)
})

test('证券篮子快捷选择：从持仓/自选去重投影并按策略范围核验候选身份', () => {
  const items = toQuickItems([
    { ticker: '513180', name: '恒生科技ETF华夏', asset_type: 'fund', instrument_key: 'SSE:513180' },
    { ticker: '513180', name: '重复条目' },
    { ticker: '600519', display_name: '贵州茅台', asset_type: 'stock', instrument_key: 'SSE:600519' },
    { ticker: '000001' },
  ])
  assert.deepEqual(
    items.map((x) => [x.ticker, x.label]),
    [
      ['513180', '恒生科技ETF华夏'],
      ['600519', '贵州茅台'],
      ['000001', '000001'],
    ],
  )
  assert.equal(isNonStockItem(items[0]), true)
  assert.equal(isNonStockItem(items[1]), false)
  assert.equal(isNonStockItem({ ticker: '159740' }), true)
  assert.equal(isNonStockItem({ ticker: '600519' }), false)

  const etf = {
    code: '513180',
    name: '恒生科技ETF华夏',
    kind: 'fund' as const,
    entity_id: 'FUND:513180',
    instrument_key: 'SSE:513180',
    identity_version: 'v1',
    usable_for_confirmation: true,
  }
  const okResult = { status: 'ok' as const, usable_for_confirmation: true, candidates: [etf] }
  assert.deepEqual(resolveQuickCandidate(items[0], okResult, '固定篮子').security, etf)
  assert.match(resolveQuickCandidate(items[0], okResult, '动态资产池').error || '', /动态资产池/)
  const composed = resolveQuickCandidate(items[0], okResult, '组合条件')
  assert.equal(composed.security, undefined)
  assert.match(composed.error ?? '', /组合条件.*沪深 A 股/)
  assert.doesNotMatch(composed.error ?? '', /动态资产池/)

  const staleResult = {
    status: 'stale' as const,
    usable_for_confirmation: false,
    candidates: [etf],
  }
  assert.equal(resolveQuickCandidate(items[0], staleResult, '固定篮子').security, undefined)
  assert.ok(resolveQuickCandidate(items[0], staleResult, '固定篮子').error)
  assert.deepEqual(
    filterQuickItems(items, '茅台').map((x) => x.ticker),
    ['600519'],
  )
  assert.deepEqual(
    filterQuickItems(items, '5131').map((x) => x.ticker),
    ['513180'],
  )
})

test('名录失效时展示最近验证时间与安全原因，不能选用过期证券', () => {
  const stale = {
    status: 'stale' as const, usable_for_confirmation: false, candidates: [],
    sources: [{ market: 'HKEX', fetched_at: 1797914818, status: 'stale', reason: '名录可能截断' }],
  }
  assert.match(searchMessage(stale), /上次核实.*2026/)
  assert.match(searchMessage(stale), /名录可能截断/)
  assert.deepEqual(selectableSecurities(stale), [])
  const unknown = { status: 'unresolved' as const, usable_for_confirmation: false, candidates: [] }
  assert.match(searchMessage(unknown), /中文简称.*补充证券代码/)
  assert.doesNotMatch(searchMessage(unknown), /暂时无法读取/)
  assert.deepEqual(selectableSecurities(unknown), [])
})
