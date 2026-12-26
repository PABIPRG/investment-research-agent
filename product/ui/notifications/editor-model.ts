import type { ChannelKey } from '../../notification-channels.js'
import { normalizeEmailSecurity } from './email-presets.js'
import { fields, secretFields, type Config } from './model.js'
import { pushForm } from './push-forms.js'
import { pushIssue } from './push-validation.js'

export type { ChannelKey }
export type EditSection = 'general' | 'schedule' | ChannelKey

export type NotificationDraft = {
  enabled: boolean
  quiet: boolean
  start: string
  end: string
  channelEnabled: boolean
  external: Record<string, string | number | boolean>
}

const KEY_RE = /^[A-Za-z0-9_-]{1,256}$/
const HOST_RE = /^[A-Za-z0-9.-]{1,253}$/
const EMAIL_RE = /^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/

export function extractBarkKey(raw: string): string | null {
  // 只读取官方推送路径的第一段。标题、正文和查询参数均不提交。
  const key = raw.trim().match(/^https:\/\/api\.day\.app\/([^/?#]+)(?:[/?#]|$)/i)?.[1]
  return key && KEY_RE.test(key) && !['push', 'mcp', 'register', 'ping'].includes(key) ? key : null
}

export function extractWecomKey(raw: string): string | null {
  const value = raw.trim()
  if (!value || KEY_RE.test(value)) return null
  try {
    const url = new URL(value)
    const key = url.searchParams.get('key')?.trim() || ''
    if (key && KEY_RE.test(key)) return key
  } catch {
    const match = value.match(/[?&]key=([A-Za-z0-9_-]{1,256})(?:&|$)/)
    if (match) return match[1]
  }
  return null
}

function parsePort(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : null
  }
  return null
}

export function notificationDraft(config: Config, section: EditSection): NotificationDraft {
  const external = Object.fromEntries(
    Object.keys(fields[section] || {}).map((key) => [
      key,
      secretFields.has(key)
        ? ''
        : key === 'security'
          ? normalizeEmailSecurity(config.external[section]?.security)
          : (config.external[section]?.[key] ?? (key === 'port' ? 587 : '')),
    ]),
  )
  return {
    enabled: config.enabled,
    quiet: !!config.quiet_hours,
    start: config.quiet_hours?.start || '22:00',
    end: config.quiet_hours?.end || '08:00',
    channelEnabled: config.channels.includes(section),
    external,
  }
}

/** Only the opened editor's scope is merged; other saved settings remain intact. */
export function notificationPatch(config: Config, section: EditSection, draft: NotificationDraft) {
  const channel = !['general', 'schedule'].includes(section)
  const channels = channel
    ? draft.channelEnabled && !draft.external.clear
      ? [...new Set([...config.channels, section])]
      : config.channels.filter((c) => c !== section)
    : config.channels
  if (
    channel &&
    section !== 'app' &&
    section !== 'webpush' &&
    draft.external.clear &&
    !channels.length
  ) {
    channels.push('app')
  }
  let externalPayload: Record<string, string | number | boolean> = draft.external
  if (channel && section === 'email' && !draft.external.clear) {
    const port = parsePort(draft.external.port)
    externalPayload = {
      ...draft.external,
      port: port ?? (typeof draft.external.port === 'number' ? draft.external.port : 0),
      security: normalizeEmailSecurity(draft.external.security),
    }
  }
  return {
    expected_revision: config.revision,
    enabled: section === 'general' ? draft.enabled : config.enabled,
    channels,
    timezone: config.timezone,
    quiet_hours:
      section === 'schedule'
        ? draft.quiet
          ? { start: draft.start, end: draft.end }
          : null
        : config.quiet_hours,
    external:
      channel && section !== 'app' && section !== 'webpush' ? { [section]: externalPayload } : {},
  }
}

export function hasNotificationChanges(
  config: Config,
  section: EditSection,
  draft: NotificationDraft,
): boolean {
  if (section === 'general') return draft.enabled !== config.enabled
  if (section === 'schedule') {
    const hadQuiet = !!config.quiet_hours
    if (draft.quiet !== hadQuiet) return true
    if (!draft.quiet) return false
    return draft.start !== config.quiet_hours?.start || draft.end !== config.quiet_hours?.end
  }
  const wasEnabled = config.channels.includes(section)
  if (draft.external.clear) return !!config.external[section]?.configured || wasEnabled
  if (draft.channelEnabled !== wasEnabled) return true
  if (section === 'app') return false
  const saved = config.external[section]
  for (const key of Object.keys(fields[section] || {})) {
    const current = draft.external[key]
    if (secretFields.has(key)) {
      if (String(current ?? '').length > 0) return true
      continue
    }
    const initial =
      key === 'security'
        ? normalizeEmailSecurity(saved?.security)
        : (saved?.[key] ?? (key === 'port' ? 587 : ''))
    if (key === 'port') {
      if (String(current ?? '').trim() !== String(initial)) return true
    } else if (key === 'security') {
      if (normalizeEmailSecurity(current) !== initial) return true
    } else if (String(current ?? '') !== String(initial)) {
      return true
    }
  }
  return false
}

export function notificationIssue(
  config: Config,
  section: EditSection,
  draft: NotificationDraft,
): string {
  if (!notificationPatch(config, section, draft).channels.length) {
    return '至少保留一个渠道。若希望停止全部提醒，请关闭提醒总开关。'
  }
  if (section === 'schedule' && draft.quiet && (!draft.start || !draft.end)) {
    return '请填写完整的静默开始与结束时间。'
  }
  if (section === 'general' || section === 'schedule' || section === 'app') return ''
  if (draft.external.clear) return ''

  const saved = config.external[section]
  const push = pushForm(section)
  if (push && !['wecom', 'serverchan', 'bark'].includes(section))
    return pushIssue(section, draft, saved)
  if (push) {
    const { name: keyName, label } = push.fields[0]
    const val = String(draft.external[keyName] ?? '')
    if (val && !KEY_RE.test(val)) {
      if (section === 'bark') {
        return extractBarkKey(val)
          ? '请先提取设备密钥，再保存设置。'
          : '请填写设备密钥，或粘贴以 https://api.day.app/ 开头的推送链接。'
      }
      return '请填写渠道密钥本身，不要填写完整网址。'
    }
    if (draft.channelEnabled && !val && !saved?.secret_saved?.[keyName]) {
      return `启用前请先填写${label}。`
    }
    return ''
  }

  if (section === 'email') {
    const host = String(draft.external.host ?? '').trim()
    const port = parsePort(draft.external.port)
    const username = String(draft.external.username ?? '').trim()
    const password = String(draft.external.password ?? '')
    const sender = String(draft.external.sender ?? '').trim()
    const destination = String(draft.external.destination ?? '').trim()
    const hasPassword = !!password || !!saved?.secret_saved?.password

    if (host && !HOST_RE.test(host)) return 'SMTP 主机格式无效，请填写域名或 IP 地址。'
    if (port === null) return 'SMTP 端口必须在 1～65535 之间。'
    if (sender && !EMAIL_RE.test(sender)) return '发件邮箱格式无效，请填写单个有效邮箱地址。'
    if (destination && !EMAIL_RE.test(destination)) {
      return '收件邮箱格式无效，请填写单个有效邮箱地址。'
    }
    if (username && !hasPassword) return '填写 SMTP 用户名时，请同时填写 SMTP 密码或授权码。'

    if (draft.channelEnabled) {
      const missing: string[] = []
      if (!host) missing.push('SMTP 主机')
      if (!sender) missing.push('发件邮箱')
      if (!destination) missing.push('收件邮箱')
      if (missing.length) return `启用邮件提醒前，请先填写：${missing.join('、')}。`
    }
  }
  return ''
}
