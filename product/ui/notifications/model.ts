import { pushForms } from './push-forms.js'
export { channelLabels } from '../../notification-channels.js'

export const fields: Record<string, Record<string, string>> = {
  ...Object.fromEntries(
    Object.entries(pushForms).map(([channel, form]) => [
      channel,
      Object.fromEntries(form.fields.map(({ name, label }) => [name, label])),
    ]),
  ),
  email: {
    host: 'SMTP 主机',
    port: 'SMTP 端口',
    security: '加密方式',
    username: 'SMTP 用户名',
    password: 'SMTP 密码',
    sender: '发件邮箱',
    destination: '收件邮箱',
  },
}
export const secretFields = new Set([
  ...Object.values(pushForms).flatMap((form) => form.fields.map((field) => field.name)),
  'password',
])
export type Config = {
  revision: number
  enabled: boolean
  channels: string[]
  timezone: string
  quiet_hours: { start: string; end: string } | null
  external_status: string
  external: Record<
    string,
    { configured: boolean; secret_saved: Record<string, boolean>; [key: string]: any }
  >
}
export const deliveryLabels: Record<string, string> = {
  queued: '等待发送',
  deferred: '静默暂缓',
  retry: '等待重试',
  in_flight: '发送中',
  accepted: '已提交渠道，送达待确认',
  delivered: '已送达应用内',
  unknown: '发送结果未知，请先核对',
  failed: '发送失败',
  cancelled: '已取消发送',
}
export function decisionText(detail: string, reason: string) {
  if (/^judgement_unknown:/.test(detail || '')) return '当前证据不足，尚不能判断是否发生重要变化'
  const readable = (detail || '')
    .replace(/^notable_change=(?:met|unmet|unknown)\s*/, '')
    .replace(/^（(.*)）$/, '$1')
  return (
    readable ||
    (
      {
        condition_met: '变化满足联系约定',
        no_material_change: '没有值得联系的新变化',
        condition_unknown: '资料不足，暂不能判断',
        research_failed: '研究执行失败',
        due_reminder: '按约到期提醒',
        quiet_hours: '处于静默时段',
      } as Record<string, string>
    )[reason] ||
    '请回访委托核对判断依据'
  )
}
