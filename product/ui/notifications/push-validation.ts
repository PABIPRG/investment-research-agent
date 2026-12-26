import type { ChannelKey } from '../../notification-channels.js'
import type { NotificationDraft } from './editor-model.js'
import type { Config } from './model.js'
import { pushForm } from './push-forms.js'

const formats: Record<string, [RegExp, string]> = {
  spt: [/^SPT_[\w-]{1,252}$/, '请填写以 SPT_ 开头的个人推送令牌。'],
  bot_token: [/^[1-9]\d{0,19}:[\w-]{1,256}$/, '请填写 BotFather 提供的 Bot Token。'],
  chat_id: [
    /^(?:-?[1-9]\d{0,19}|@[a-zA-Z][a-zA-Z0-9_]{3,31})$/,
    '请填写数字聊天 ID 或 @频道用户名。',
  ],
  token: [/^[A-Za-z0-9._~+/-]+=*$/, '请填写令牌本身，不要添加请求头或网址。'],
  topic: [/^[\w-]{1,64}$/, '主题限 1～64 个字母、数字、下划线或短横线。'],
  secret: [/^[!-~]{1,256}$/, '请核对机器人签名密钥。'],
  app_token: [/^[A-Za-z0-9]{30}$/, '应用令牌应为 30 位字母或数字。'],
  user_key: [/^[A-Za-z0-9]{30}$/, '用户密钥应为 30 位字母或数字。'],
  feishu: [
    /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[\w-]{1,256}$/,
    '请粘贴飞书群机器人的完整 Webhook 地址。',
  ],
  dingtalk: [
    /^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[\w-]{1,256}$/,
    '请粘贴钉钉群机器人的完整 Webhook 地址。',
  ],
}

// 此处只做离线输入反馈。域名解析与实际连接限制由通知服务强制执行。
export function validService(value: string, base: boolean) {
  if (
    !/^https:\/\/[^/?#]+/i.test(value) ||
    /[^\x21-\x7e]|[\\#]/.test(value) ||
    (base && value.includes('?'))
  )
    return false
  try {
    const url = new URL(value)
    const host = url.hostname
    if (url.username || url.password || url.port === '0' || url.pathname.startsWith('//'))
      return false
    if (host.startsWith('['))
      return !/^\[(?:::(?:1|ffff:.*)?|f[cd][\da-f]{2}:.*|fe[89ab][\da-f]:.*)\]$/i.test(host)
    if (!host.includes('.') || /\.(?:local|localhost|internal|home\.arpa|localdomain)$/.test(host))
      return false
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const [a, b] = host.split('.').map(Number)
      if (
        [0, 10, 127].includes(a) ||
        a >= 224 ||
        (a === 192 && b === 168) ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 100 && b >= 64 && b <= 127)
      )
        return false
    }
    return true
  } catch {
    return false
  }
}

export function pushIssue(
  section: ChannelKey,
  draft: NotificationDraft,
  saved: Config['external'][string] | undefined,
) {
  const form = pushForm(section)
  if (!form) return ''
  const input = draft.external
  const replacing = !!(input.url || input.server_url || input.webhook)
  const editing = draft.channelEnabled || Object.values(input).some(Boolean)
  for (const { name, label, optional } of form.fields) {
    const value = String(input[name] ?? '')
    if (!value) {
      const stored = saved?.secret_saved?.[name]
      if (stored && replacing && ['token', 'topic', 'secret'].includes(name))
        return '更换地址需重新填写' + label + '，或先清除该渠道配置。'
      if (editing && !optional && !stored) return '请填写' + label + '。'
      continue
    }
    if (value.length > 1000 || /[\r\n]/.test(value)) return '请核对' + label + '的长度和格式。'
    if ((name === 'url' || name === 'server_url') && !validService(value, name === 'server_url')) {
      return name === 'server_url'
        ? '请填写公网 HTTPS 服务根地址，不要包含查询参数。'
        : '请填写有效的公网 HTTPS 接收地址。'
    }
    const format = formats[name === 'webhook' ? section : name]
    if (format && !format[0].test(value)) return format[1]
  }
  return ''
}
