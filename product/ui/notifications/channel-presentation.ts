import { channelKeys, type ChannelKey } from '../../notification-channels.js'
import { pushForms } from './push-forms.js'
import { securityBadgeLabel } from './email-presets.js'
import { channelLabels, type Config } from './model.js'

export type ChannelPresentation = {
  key: ChannelKey
  group: string
  label: string
  kindLabel: string
  description: string
  enabled: boolean
  configured: boolean
  tone: 'active' | 'warn' | 'muted'
  statusLabel: string
  summary: string
  detail?: string
  testable: boolean
  testDisabledReason?: string
}

const CHANNEL_META = {
  app: { group: '常规', kindLabel: '内置', description: '实时弹窗提醒，支持一键回访委托与证据' },
  webpush: {
    group: '常规',
    kindLabel: 'Web Push',
    description: '关闭页面后仍可接收，点击查看对应事项',
  },
  email: {
    group: '常规',
    kindLabel: 'SMTP',
    description: '对话提问和确认等待 5 分钟，仍未处理时按对话合并发信',
  },
  ...pushForms,
}

// 筛选项沿用目录顺序，不随用户启停渠道而换位。
export const channelGroups = [...new Set(channelKeys.map((key) => CHANNEL_META[key].group))]

export function channelPresentations(config: Config): ChannelPresentation[] {
  const rows = channelKeys.map((key) => {
    const meta = CHANNEL_META[key]
    const enabled = config.channels.includes(key)
    const ext = config.external[key]
    const configured = key === 'app' || !!ext?.configured
    const tone: ChannelPresentation['tone'] = !enabled ? 'muted' : configured ? 'active' : 'warn'
    const statusLabel = !enabled
      ? configured && key !== 'app'
        ? '已配置 · 未启用'
        : '未启用'
      : configured
        ? '已启用'
        : '待补充配置'

    let summary = ''
    let detail: string | undefined
    if (key === 'app') {
      summary = '内置渠道 · 免额外凭据'
    } else if (key === 'webpush') {
      summary = configured ? `已订阅 ${ext?.device_count ?? 0} 台设备` : '尚未订阅设备'
    } else if (key === 'wecom') {
      summary = ext?.secret_saved?.key ? '机器人密钥已保存' : '尚未配置机器人密钥'
    } else if (key === 'serverchan') {
      summary = ext?.secret_saved?.sendkey ? 'SendKey 已保存' : '尚未配置 SendKey'
    } else if (key === 'bark') {
      summary = ext?.secret_saved?.device_key ? '设备密钥已保存' : '尚未配置设备密钥'
      if (configured) {
        const server = ext.server === 'custom' ? '自建服务' : '官方服务'
        detail = server + ' · ' + (ext.encryption ? ext.encryption.toUpperCase() : '未启用推送加密')
      }
    } else if (key !== 'email') {
      summary = configured ? '凭据已保存' : '尚未配置'
    } else {
      const host = typeof ext?.host === 'string' ? ext.host.trim() : ''
      const port = ext?.port
      const destination = typeof ext?.destination === 'string' ? ext.destination.trim() : ''
      const sender = typeof ext?.sender === 'string' ? ext.sender.trim() : ''
      if (configured) {
        summary = destination ? `收件：${destination}` : '邮件配置已保存'
        const parts: string[] = []
        if (host) {
          const proto = securityBadgeLabel(port, ext?.security)
          parts.push(`${host}${port ? `:${port}` : ''} (${proto})`)
        }
        if (ext?.secret_saved?.password) parts.push('密码已保存')
        detail = parts.join(' · ') || undefined
      } else if (host || sender || destination) {
        const missing: string[] = []
        if (!host) missing.push('SMTP 主机')
        if (!sender) missing.push('发件邮箱')
        if (!destination) missing.push('收件邮箱')
        if (ext?.username && !ext?.secret_saved?.password) missing.push('SMTP 密码')
        summary = missing.length ? `待补齐：${missing.join('、')}` : '配置尚未完成'
      } else {
        summary = '尚未配置 SMTP 与收件邮箱'
      }
    }

    const testable = config.enabled && enabled && configured
    let testDisabledReason: string | undefined
    if (!config.enabled) testDisabledReason = '需先开启提醒总开关'
    else if (!enabled) testDisabledReason = '启用此渠道后可测试'
    else if (!configured) testDisabledReason = '补齐配置后可测试'

    return {
      key,
      label: channelLabels[key],
      group: meta.group,
      kindLabel: meta.kindLabel,
      description: meta.description,
      enabled,
      configured,
      tone,
      statusLabel,
      summary,
      detail,
      testable,
      testDisabledReason,
    }
  })
  return rows.sort((a, b) => Number(b.enabled) - Number(a.enabled))
}
