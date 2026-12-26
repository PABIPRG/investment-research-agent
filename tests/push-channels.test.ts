import test from 'node:test'
import assert from 'node:assert/strict'
import { createNotificationTools } from '../product/chat/notification-tools.js'
import { channelPresentations } from '../product/ui/notifications/channel-presentation.js'
import {
  hasNotificationChanges,
  notificationDraft,
  notificationIssue,
  notificationPatch,
  type ChannelKey,
} from '../product/ui/notifications/editor-model.js'
import { channelLabels, type Config } from '../product/ui/notifications/model.js'

const settings: Config = {
  revision: 5,
  enabled: true,
  channels: ['app', 'bark'],
  timezone: 'Asia/Shanghai',
  quiet_hours: null,
  external_status: '',
  external: {},
}
const examples = {
  wxpusher: { spt: 'SPT_syntheticExample' },
  feishu: {
    webhook: 'https://open.feishu.cn/open-apis/bot/v2/hook/synthetic-test',
    secret: 'sampleSecret',
  },
  telegram: { bot_token: '123456:synthetic-Token', chat_id: '-1001234567' },
  webhook: { url: 'https://hooks.example.org/abc?sig=synthetic', token: 'sampleToken' },
  pushplus: { token: 'test-message-token' },
  ntfy: {
    topic: 'test-topic',
    server_url: 'https://notify.example.org/prefix',
    token: 'sampleToken',
  },
  pushover: { app_token: 'A'.repeat(30), user_key: 'U'.repeat(30) },
  gotify: { server_url: 'https://push.example.org/', token: 'sampleToken' },
  dingtalk: {
    webhook: 'https://oapi.dingtalk.com/robot/send?access_token=test-token',
    secret: 'sampleSecret',
  },
}
const names = Object.keys(examples) as (keyof typeof examples)[]
const channels = ['app', 'webpush', 'email', 'serverchan', 'wecom', 'bark', ...names]
const saved = {
  ...settings,
  channels,
  external: Object.fromEntries(
    channels.slice(1).map((key) => {
      const values = examples[key as keyof typeof examples] ?? {}
      return [
        key,
        {
          configured: true,
          secret_saved: Object.fromEntries(Object.keys(values).map((k) => [k, true])),
          ...values,
        },
      ]
    }),
  ),
}
test('所有推送渠道走同一设置入口，凭据、地址和接收目标永不回填', () => {
  assert.deepEqual(Object.keys(channelLabels).sort(), [...channels].sort())
  const rows = channelPresentations(saved)
  assert.equal(rows.length, 15)
  for (const key of names) {
    const fresh = notificationDraft(settings, key)
    fresh.channelEnabled = true
    assert.ok(notificationIssue(settings, key, fresh))
    Object.assign(fresh.external, examples[key])
    assert.equal(notificationIssue(settings, key, fresh), '')
    const updated = notificationPatch(settings, key, fresh)
    assert.deepEqual(updated.external, { [key]: examples[key] })
    assert.deepEqual(updated.channels, ['app', 'bark', key])
    const reopened = notificationDraft(saved, key)
    assert.deepEqual(
      reopened.external,
      Object.fromEntries(Object.keys(examples[key]).map((k) => [k, ''])),
    )
    assert.equal(hasNotificationChanges(saved, key, reopened), false)
    assert.equal(notificationIssue(saved, key, reopened), '')
    const row = rows.find((r) => r.key === key)!
    assert.equal(row.testable, true)
    for (const secret of Object.values(examples[key]))
      assert.ok(!JSON.stringify(row).includes(secret))
    reopened.external = { clear: true }
    assert.deepEqual(
      notificationPatch(saved, key, reopened).channels,
      channels.filter((k) => k !== key),
    )
  }
})

test('已启用的渠道优先显示，组内顺序稳定，提醒总开关不改变渠道选择', () => {
  const chosen = ['gotify', 'feishu', 'bark']
  const original = Object.keys(channelLabels)
  for (const enabled of [true, false]) {
    const rows = channelPresentations({ ...saved, enabled, channels: chosen })
    assert.deepEqual(
      rows.slice(0, 3).map((row) => row.key),
      ['bark', 'feishu', 'gotify'],
    )
    assert.deepEqual(
      rows.slice(3).map((row) => row.key),
      original.filter((key) => !chosen.includes(key)),
    )
    assert.deepEqual(
      rows.filter((row) => row.group === '自定义服务').map((row) => row.key),
      ['gotify', 'webhook', 'ntfy'],
    )
    assert.ok(rows.slice(0, 3).every((row) => row.tone === 'active' && row.testable === enabled))
  }
  assert.deepEqual(chosen, ['gotify', 'feishu', 'bark'])
  const incomplete = channelPresentations({ ...settings, channels: ['webpush'] })
  assert.equal(incomplete[0].key, 'webpush')
  assert.equal(incomplete[0].tone, 'warn')
  assert.equal(incomplete[0].statusLabel, '待补充配置')
})

test('清除最后一个外部渠道与聊天一致，保留应用内，单纯停用仍需保留一个渠道', () => {
  const only = { ...saved, channels: ['telegram'] }
  const draft = notificationDraft(only, 'telegram')
  draft.channelEnabled = false
  assert.match(notificationIssue(only, 'telegram', draft), /至少保留/)
  draft.external = { clear: true }
  assert.equal(notificationIssue(only, 'telegram', draft), '')
  assert.deepEqual(notificationPatch(only, 'telegram', draft).channels, ['app'])
})
test('配置阶段拒绝不完整目标、仿冒群地址和非 HTTPS 服务，换站不能复用旧凭据', () => {
  const invalid: [ChannelKey, Record<string, string>][] = [
    ['wxpusher', { spt: 'AT_simulated' }],
    ['feishu', { webhook: 'https://open.feishu.cn.other.org/open-apis/bot/v2/hook/key' }],
    ['telegram', { chat_id: '123' }],
    ['telegram', { bot_token: '100:fake', chat_id: '123,456' }],
    ['webhook', { url: 'http://example.org/hook' }],
    ['webhook', { url: 'https://localhost/path' }],
    ['webhook', { url: 'https://127.0.0.1/hook' }],
    ['webhook', { url: 'https://user@example.org/path' }],
    ['pushplus', { token: 'https://example.org' }],
    ['ntfy', { topic: 'one,two' }],
    ['gotify', { server_url: 'https://example.org/?k=v', token: 'fake' }],
    ['dingtalk', { webhook: 'https://oapi.dingtalk.com/robot/send?access_token=abc&sign=fake' }],
    ['pushover', { app_token: 'bad', user_key: 'U'.repeat(30) }],
  ]
  for (const [key, values] of invalid) {
    const draft = notificationDraft(settings, key)
    Object.assign(draft.external, values)
    assert.ok(notificationIssue(settings, key, draft), key)
  }
  for (const key of ['webhook', 'gotify', 'ntfy'] as const) {
    const next = notificationDraft(saved, key)
    next.external[key === 'webhook' ? 'url' : 'server_url'] = 'https://new.example.org'
    assert.match(notificationIssue(saved, key, next), /重新填写/)
  }
  const publicTopic = notificationDraft(settings, 'ntfy')
  publicTopic.external.topic = 'private-random-name'
  assert.equal(notificationIssue(settings, 'ntfy', publicTopic), '')
})
test('聊天允许全部 15 种渠道，9 种新渠道可确认测试与清除，禁止自行填写地址、令牌', async () => {
  const previous = globalThis.fetch
  const exec = {
    agent: { session: { id: 'synthetic-chat' } },
    callId: 'scenario',
    signal: new AbortController().signal,
  } as any
  const confirmations: string[] = []
  let submitted: any
  try {
    globalThis.fetch = async (url, init) => {
      if (init?.body) submitted = JSON.parse(String(init.body))
      if (String(url).includes('/tests/'))
        return Response.json({ channel: submitted.channel, status: 'prepared' })
      return Response.json(saved)
    }
    const tools = createNotificationTools('http://127.0.0.1:18000', 'fixture', async (q) => {
      confirmations.push(JSON.stringify(q))
      return { answers: [{ id: 'business-confirm', selected: ['确认执行'] }] }
    })
    const run = (name: string, args: any) =>
      tools.find((t) => t.name === name)!.execute(args, exec) as Promise<any>
    const read = await run('read_notification_settings', {})
    await run('update_notification_preferences', {
      expected_revision: 5,
      enabled: true,
      channels,
      timezone: settings.timezone,
      quiet_hours: null,
    })
    assert.deepEqual(submitted.channels, channels)
    for (const channel of names) {
      const args = { channel, expected_revision: 5 }
      await assert.rejects(
        run('prepare_notification_test', { ...args, ...examples[channel] }),
        /未允许字段/,
      )
      await run('prepare_notification_test', args)
      assert.equal(submitted.channel, channel)
      await run('clear_notification_channel', args)
      assert.deepEqual(submitted.external, { [channel]: { clear: true } })
      assert.deepEqual(
        submitted.channels,
        channels.filter((c) => c !== channel),
      )
      assert.ok(confirmations.at(-1)!.includes(channelLabels[channel]))
      for (const value of Object.values(examples[channel]))
        assert.ok(!JSON.stringify([read, confirmations]).includes(value))
    }
    assert.equal(confirmations.length, 10)
  } finally {
    globalThis.fetch = previous
  }
})
