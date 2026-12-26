/** 提醒方式和聊天确认使用相同的渠道名称。 */
const labels = {
  app: '应用内',
  webpush: '浏览器推送',
  email: '邮件',
  serverchan: 'Server 酱',
  bark: 'Bark',
  wxpusher: 'WxPusher',
  pushplus: 'PushPlus',
  pushover: 'Pushover',
  wecom: '企业微信',
  feishu: '飞书',
  telegram: 'Telegram Bot',
  dingtalk: '钉钉',
  webhook: '通用 Webhook',
  ntfy: 'ntfy',
  gotify: 'Gotify',
}

export type ChannelKey = keyof typeof labels
export const channelLabels: Record<string, string> = labels
export const channelKeys = Object.keys(labels) as ChannelKey[]
export const configurableChannels = channelKeys.filter((key) => key !== 'app' && key !== 'webpush')
