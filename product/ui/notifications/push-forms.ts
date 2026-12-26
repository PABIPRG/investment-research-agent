import type { ChannelKey } from '../../notification-channels.js'

export type PushChannel = Exclude<ChannelKey, 'app' | 'webpush' | 'email'>
export type PushField = {
  name: string
  label: string
  placeholder: string
  optional?: boolean
}
type PushForm = {
  group: '个人推送' | '聊天机器人' | '自定义服务'
  kindLabel: string
  description: string
  hint: string
  fields: PushField[]
}

const signature = {
  name: 'secret',
  label: '签名密钥',
  placeholder: '群机器人开启加签时填写',
  optional: true,
}
const bearer = {
  name: 'token',
  label: '访问令牌',
  placeholder: '只填令牌，无需 Bearer 前缀',
  optional: true,
}
const server = {
  name: 'server_url',
  label: '服务根地址',
  placeholder: 'https://notify.example.com',
}

export const pushForms: Record<PushChannel, PushForm> = {
  wecom: {
    group: '聊天机器人',
    kindLabel: '群机器人',
    description: '通过企业微信群机器人 Webhook 发送推送',
    hint: '在企业微信群机器人设置中复制 Webhook 地址的 key 值。',
    fields: [{ name: 'key', label: '机器人密钥', placeholder: '填写 Webhook 中 key= 后的密钥' }],
  },
  serverchan: {
    group: '个人推送',
    kindLabel: '微信推送',
    description: '通过 Server 酱将提醒转发至个人微信',
    hint: '仅填写 SendKey 本身，无需填写完整推送网址。',
    fields: [{ name: 'sendkey', label: 'SendKey', placeholder: '例如 SCT...' }],
  },
  bark: {
    group: '个人推送',
    kindLabel: 'iOS 推送',
    description: '通过 Bark 将提醒发送到 iPhone',
    hint: '选择 Bark App 中注册设备的服务器。',
    fields: [
      {
        name: 'device_key',
        label: '设备密钥（Device Key）',
        placeholder: '填写设备密钥或粘贴对应的推送链接',
      },
      { name: 'server_url', label: '服务根地址', placeholder: 'https://bark.example.com' },
      { name: 'auth_username', label: '访问用户名', placeholder: 'Basic 用户名' },
      { name: 'auth_password', label: '访问密码', placeholder: 'Basic 密码' },
      { name: 'encryption_key', label: '加密密钥', placeholder: '与 Bark App 的加密密钥一致' },
    ],
  },
  wxpusher: {
    group: '个人推送',
    kindLabel: '个人账号',
    description: '在 WxPusher 手机或电脑客户端接收提醒',
    hint: '在 WxPusher 客户端「我的 → SPT」复制个人推送令牌。微信接收需另行绑定和激活。',
    fields: [{ name: 'spt', label: '个人推送令牌（SPT）', placeholder: '以 SPT_ 开头' }],
  },
  pushplus: {
    group: '个人推送',
    kindLabel: '微信推送',
    description: '通过 PushPlus 微信渠道接收个人提醒',
    hint: '发送账号需完成实名认证。建议使用可单独撤销的消息令牌，并核对账号的转发规则。',
    fields: [{ name: 'token', label: '推送令牌', placeholder: '消息 Token 或用户 Token' }],
  },
  pushover: {
    group: '个人推送',
    kindLabel: '多设备',
    description: '向 Pushover 账号下的设备发送普通优先级提醒',
    hint: '在 Pushover 账号页和应用页分别复制密钥。请使用个人 User Key，群组密钥会通知其他成员。',
    fields: [
      { name: 'user_key', label: '用户密钥（User Key）', placeholder: '30 位字母或数字' },
      { name: 'app_token', label: '应用令牌（API Token）', placeholder: '30 位字母或数字' },
    ],
  },
  feishu: {
    group: '聊天机器人',
    kindLabel: '群机器人',
    description: '在飞书群里接收带回访入口的富文本提醒',
    hint: '在飞书群中添加自定义机器人，复制 Webhook 地址。若要求关键词，可设置为“火火”。群成员都能看到提醒。',
    fields: [
      {
        name: 'webhook',
        label: '群机器人 Webhook',
        placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/…',
      },
      signature,
    ],
  },
  telegram: {
    group: '聊天机器人',
    kindLabel: '聊天或频道',
    description: '通过机器人向指定的个人、群组或频道发消息',
    hint: '先向机器人发送消息，或把它加入目标群组或频道并授予发言权限。请确认接收范围。',
    fields: [
      {
        name: 'bot_token',
        label: '机器人令牌（Bot Token）',
        placeholder: '填写 BotFather 提供的令牌',
      },
      { name: 'chat_id', label: '接收目标（Chat ID）', placeholder: '数字聊天 ID 或 @频道用户名' },
    ],
  },
  dingtalk: {
    group: '聊天机器人',
    kindLabel: '群机器人',
    description: '向提供 Webhook 的钉钉群机器人发送提醒',
    hint: '复制群机器人的 Webhook 地址。若要求关键词，可设置为“火火”。群成员都能看到提醒。仅有应用凭据时无法接入。',
    fields: [
      {
        name: 'webhook',
        label: '群机器人 Webhook',
        placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=…',
      },
      signature,
    ],
  },
  webhook: {
    group: '自定义服务',
    kindLabel: 'HTTPS',
    description: '把标题、正文和可用的回访链接发送给自动化流程',
    hint: '向可信的公网 HTTPS 地址 POST JSON，字段为 title、message 和可选的 url。接收端可触发后续操作，包括测试消息。',
    fields: [
      { name: 'url', label: '接收地址', placeholder: 'https://hooks.example.com/…' },
      bearer,
    ],
  },
  ntfy: {
    group: '自定义服务',
    kindLabel: '主题推送',
    description: '推送到 ntfy.sh 或自建服务的指定主题',
    hint: '首次留空地址使用 ntfy.sh。自建服务需要公网 HTTPS。开放主题的订阅者都能看到提醒，请使用受保护的主题。',
    fields: [
      { name: 'topic', label: '主题（Topic）', placeholder: '1～64 位字母、数字、下划线或短横线' },
      { ...server, optional: true, placeholder: '默认 https://ntfy.sh' },
      bearer,
    ],
  },
  gotify: {
    group: '自定义服务',
    kindLabel: '自建推送',
    description: '通过自建 Gotify 服务在安卓设备或网页接收提醒',
    hint: '填写公网 HTTPS 服务根地址，不要附加 /message。在 Gotify 的应用列表创建应用并复制令牌。',
    fields: [
      server,
      { name: 'token', label: '应用令牌', placeholder: '请使用应用令牌（App Token）' },
    ],
  },
}

export function pushForm(key: ChannelKey): PushForm | undefined {
  if (key !== 'email' && key !== 'webpush' && key !== 'app') return pushForms[key]
}
