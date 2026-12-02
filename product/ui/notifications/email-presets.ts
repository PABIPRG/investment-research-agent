export type EmailSecurity = 'auto' | 'ssl' | 'starttls'

export type EmailProviderPreset = {
  id: string
  name: string
  domains: string[]
  host: string
  port: number
  security: 'ssl' | 'starttls'
  authHint: string
  featured?: boolean
}

/**
 * Curated mainstream SMTP presets (aligned with Nodemailer well-known services
 * and major Chinese personal/enterprise email providers). No network lookups.
 */
export const EMAIL_PRESETS: EmailProviderPreset[] = [
  {
    id: 'qq',
    name: 'QQ 邮箱',
    domains: ['qq.com', 'foxmail.com'],
    host: 'smtp.qq.com',
    port: 465,
    security: 'ssl',
    authHint: '需在 QQ 邮箱「设置 → 账号」开启 SMTP 服务并填写 16 位授权码。',
    featured: true,
  },
  {
    id: '163',
    name: '网易 163',
    domains: ['163.com'],
    host: 'smtp.163.com',
    port: 465,
    security: 'ssl',
    authHint: '需在 163 邮箱开启 POP3/SMTP 服务并填写客户端授权密码，发件邮箱须与用户名一致。',
    featured: true,
  },
  {
    id: '126',
    name: '网易 126',
    domains: ['126.com'],
    host: 'smtp.126.com',
    port: 465,
    security: 'ssl',
    authHint: '需在 126 邮箱开启 POP3/SMTP 服务并填写客户端授权密码。',
  },
  {
    id: 'yeah',
    name: '网易 Yeah',
    domains: ['yeah.net'],
    host: 'smtp.yeah.net',
    port: 465,
    security: 'ssl',
    authHint: '需在 Yeah 邮箱开启 POP3/SMTP 服务并填写客户端授权密码。',
  },
  {
    id: 'exmail',
    name: '腾讯企业邮',
    domains: ['exmail.qq.com'],
    host: 'smtp.exmail.qq.com',
    port: 465,
    security: 'ssl',
    authHint: '开启安全登录时需填写客户端专用密码，端口 465 使用 SSL。',
    featured: true,
  },
  {
    id: 'feishu',
    name: '飞书邮箱',
    domains: [],
    host: 'smtp.feishu.cn',
    port: 465,
    security: 'ssl',
    authHint: '需在飞书邮箱「第三方客户端登录」中生成专用密码。',
    featured: true,
  },
  {
    id: 'aliyun',
    name: '阿里个人邮',
    domains: ['aliyun.com'],
    host: 'smtp.aliyun.com',
    port: 465,
    security: 'ssl',
    authHint: '使用阿里云邮箱账号与客户端密码（端口 465 · SSL）。',
  },
  {
    id: 'qiye-aliyun',
    name: '阿里企业邮',
    domains: [],
    host: 'smtp.qiye.aliyun.com',
    port: 465,
    security: 'ssl',
    authHint: '使用阿里企业邮箱完整地址与三方客户端安全密码。',
  },
  {
    id: 'sina',
    name: '新浪邮箱',
    domains: ['sina.com', 'sina.cn'],
    host: 'smtp.sina.com',
    port: 465,
    security: 'ssl',
    authHint: '需在客户端设置中开启 POP3/SMTP 服务并使用授权码。',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    domains: ['gmail.com', 'googlemail.com'],
    host: 'smtp.gmail.com',
    port: 587,
    security: 'starttls',
    authHint: '需开启 Google 两步验证并生成 16 位「应用专用密码」。',
    featured: true,
  },
  {
    id: 'outlook',
    name: 'Outlook',
    domains: ['outlook.com', 'hotmail.com', 'live.com'],
    host: 'smtp-mail.outlook.com',
    port: 587,
    security: 'starttls',
    authHint: '端口 587 使用 STARTTLS，需开启 SMTP AUTH 或使用应用密码。',
    featured: true,
  },
  {
    id: 'icloud',
    name: 'iCloud',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    host: 'smtp.mail.me.com',
    port: 587,
    security: 'starttls',
    authHint: '需在 Apple ID 账号设置中生成「App 专用密码」。',
  },
]

export function matchEmailPresetByAddress(address: string): EmailProviderPreset | undefined {
  const trimmed = address.trim().toLowerCase()
  const at = trimmed.lastIndexOf('@')
  if (at <= 0 || at === trimmed.length - 1) return undefined
  const domain = trimmed.slice(at + 1)
  return EMAIL_PRESETS.find((preset) => preset.domains.includes(domain))
}

export function matchEmailPresetByHost(host: string): EmailProviderPreset | undefined {
  const normalized = host.trim().toLowerCase()
  if (!normalized) return undefined
  return EMAIL_PRESETS.find((preset) => preset.host === normalized)
}

export function normalizeEmailSecurity(value: unknown): EmailSecurity {
  return value === 'ssl' || value === 'starttls' ? value : 'auto'
}

export function effectiveEmailSecurity(port: unknown, security?: unknown): 'ssl' | 'starttls' {
  const mode = normalizeEmailSecurity(security)
  if (mode === 'ssl' || mode === 'starttls') return mode
  const num = typeof port === 'number' ? port : Number(String(port ?? '').trim())
  return num === 465 ? 'ssl' : 'starttls'
}

export function securityBadgeLabel(port: unknown, security?: unknown): string {
  return effectiveEmailSecurity(port, security) === 'ssl' ? 'SSL' : 'STARTTLS'
}
