import type { NotificationDraft } from './editor-model.js'
import type { Config } from './model.js'
import { validService } from './push-validation.js'

type Saved = Config['external'][string] | undefined
type Input = NotificationDraft['external']
const deviceKey = /^[A-Za-z0-9_-]{1,256}$/
const official = 'https://api.day.app'
// 浏览器会在解析 URL 时折叠 "." 与 ".." 路径，而发送端保留原路径。
const dotSegment = /\/(?:\.|%2e){1,2}(?=\/|$)/i

function validBase(base: string) {
  return validService(base, true) && !dotSegment.test(base)
}

export function barkOptions(saved: Saved) {
  return {
    server: saved?.server ?? 'official',
    auth: saved?.auth ?? 'none',
    encryption: saved?.encryption ?? 'none',
    group: saved?.group ?? '',
  }
}

// 仅接受当前目标的推送链接，不猜测反向代理路径，也不把整条链接提交给服务。
export function extractBarkKey(raw: string, base = official): string | null {
  const value = raw.trim()
  if (
    !/^https:\/\/[^/?#]+/i.test(value) ||
    !validBase(base) ||
    /[\x00-\x1f\\]/.test(value) ||
    dotSegment.test(value.split(/[?#]/, 1)[0])
  )
    return null
  try {
    const url = new URL(value)
    const server = new URL(base)
    const prefix = server.pathname.replace(/\/+$/, '') + '/'
    if (
      url.origin !== server.origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(prefix)
    )
      return null
    const key = url.pathname.slice(prefix.length).split('/')[0]
    return deviceKey.test(key) &&
      !['push', 'mcp', 'register', 'ping', 'healthz', 'info'].includes(key)
      ? key
      : null
  } catch {
    return null
  }
}

export function barkKeyInDraft(input: Input) {
  const base = input.server === 'custom' ? String(input.server_url ?? '') : official
  return extractBarkKey(String(input.device_key ?? ''), base)
}

export function barkRetained(saved: Saved, input: Input, field: string) {
  if (!saved?.secret_saved?.[field] || barkOptions(saved).server !== input.server) return false
  if (field === 'server_url') return true
  if (input.server_url) return false
  if (field === 'auth_password' && input.auth_username) return false
  if (field === 'encryption_key' && (input.device_key || input.encryption !== saved.encryption))
    return false
  return true
}

export function barkPatch(saved: Saved, input: Input): Input {
  if (input.clear) return { clear: true }
  const baseline = barkOptions(saved)
  const result: Input = {}
  for (const name of ['server', 'auth', 'encryption'] as const) {
    if (input[name] !== baseline[name]) result[name] = input[name]
  }
  const group = String(input.group ?? '').trim()
  if (group !== baseline.group) result.group = group
  const active = ['device_key']
  if (input.server === 'custom') {
    active.push('server_url')
    if (input.auth === 'basic') active.push('auth_username', 'auth_password')
  }
  if (input.encryption !== 'none') active.push('encryption_key')
  for (const field of active) if (input[field]) result[field] = input[field]
  return result
}

export function barkIssue(saved: Saved, draft: NotificationDraft) {
  const input = draft.external
  if (!draft.channelEnabled && !Object.keys(barkPatch(saved, input)).length) return ''
  const group = String(input.group ?? '')
  if (
    Array.from(group.trim()).length > 64 ||
    /[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]/u.test(group)
  )
    return '消息分组限 64 个字符，不能包含换行或控制字符。'
  const has = (key: string) => !!input[key] || barkRetained(saved, input, key)
  const custom = input.server === 'custom'
  const address = String(input.server_url ?? '')
  if (custom) {
    if (!has('server_url') || (address && !validBase(address)))
      return '请填写自建 Bark 的公网 HTTPS 根地址，可含路径前缀。'
    if (address && new URL(address).hostname === 'api.day.app') return '请改选官方服务。'
  }
  if (!has('device_key')) return '请填写此服务器对应的设备密钥。'
  if (input.device_key && !deviceKey.test(String(input.device_key))) {
    if (barkKeyInDraft(input)) return '请先提取设备密钥，再保存设置。'
    return custom
      ? '请填写设备密钥，或先填写与推送链接对应的服务根地址。'
      : '请填写设备密钥，或粘贴 Bark 官方推送链接。'
  }
  if (custom && input.auth === 'basic') {
    const user = String(input.auth_username ?? '')
    if (!has('auth_username') || (user && (!user.trim() || user.includes(':'))))
      return '请填写访问用户名，不能包含冒号。'
    if (!has('auth_password')) return '请填写访问密码。'
  }
  if (input.encryption !== 'none') {
    const algorithm = String(input.encryption).match(/^aes-(128|192|256)-(gcm|cbc|ecb)$/)
    if (!algorithm) return '请选择 Bark 支持的加密方式。'
    const length = Number(algorithm[1]) / 8
    const key = String(input.encryption_key ?? '')
    if (!has('encryption_key') || (key && (key.length !== length || /[^\x20-\x7e]/.test(key))))
      return '加密密钥需为 ' + length + ' 个 ASCII 字符，请与 Bark App 保持一致。'
  }
  if (
    Object.values(input).some((v) => String(v).length > 1000 || /[\x00-\x1f\x7f]/.test(String(v)))
  )
    return '请核对 Bark 字段的长度和格式。'
  return ''
}
