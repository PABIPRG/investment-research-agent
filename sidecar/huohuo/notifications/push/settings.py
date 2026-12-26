"""多渠道推送配置。所有字段均为只写，包括聊天 ID、主题和带密钥的 URL。"""
from dataclasses import dataclass
import re

from ...contracts import Invalid
from .transport import validate_url


@dataclass(frozen=True)
class Provider:
    name: str
    target: str
    required: tuple[str, ...]
    optional: tuple[str, ...] = ()

    def configured(self, values):
        return all(values.get(key) for key in self.required)


PROVIDERS = {
    'wxpusher': Provider('WxPusher', '已保存的 WxPusher 个人账号', ('spt',)),
    'feishu': Provider('飞书', '已保存的飞书机器人所在群聊', ('webhook',), ('secret',)),
    'telegram': Provider('Telegram Bot', '已保存的 Telegram 聊天或频道', ('bot_token', 'chat_id')),
    'webhook': Provider('通用 Webhook', '已保存的 Webhook 接收端（测试也可能触发下游操作）', ('url',), ('token',)),
    'pushplus': Provider('PushPlus', '已保存的 PushPlus 微信接收账号', ('token',)),
    'ntfy': Provider('ntfy', '已保存的 ntfy 主题及其订阅者', ('topic',), ('server_url', 'token')),
    'pushover': Provider('Pushover', '已保存的 Pushover 接收目标（群组密钥会通知全组）', ('app_token', 'user_key')),
    'gotify': Provider('Gotify', '已保存的 Gotify 应用', ('server_url', 'token')),
    'dingtalk': Provider('钉钉', '已保存的钉钉机器人所在群聊', ('webhook',), ('secret',)),
}

_PATTERN = {
    'spt': (r'SPT_[A-Za-z0-9_-]{1,252}', '请填写以 SPT_ 开头的个人推送令牌'),
    'bot_token': (r'[1-9][0-9]{0,19}:[A-Za-z0-9_-]{1,256}', '请填写 BotFather 提供的 Bot Token'),
    'chat_id': (r'(?:-?[1-9][0-9]{0,19}|@[a-zA-Z][a-zA-Z0-9_]{3,31})', '请填写数字聊天 ID 或 @频道用户名'),
    'topic': (r'[A-Za-z0-9_-]{1,64}', '主题限 1～64 个字母、数字、下划线或短横线'),
    'token': (r'[A-Za-z0-9._~+/-]+=*', '请填写令牌本身，不要添加请求头或网址'),
    'secret': (r'[!-~]{1,256}', '请核对机器人签名密钥'),
    'app_token': (r'[A-Za-z0-9]{30}', '应用令牌应为 30 位字母或数字'),
    'user_key': (r'[A-Za-z0-9]{30}', '用户密钥应为 30 位字母或数字'),
}
_BOTS = {
    'feishu': r'https://open\.feishu\.cn/open-apis/bot/v2/hook/[a-zA-Z0-9_-]{1,256}',
    'dingtalk': r'https://oapi\.dingtalk\.com/robot/send\?access_token=[a-zA-Z0-9_-]{1,256}',
}


def validate_provider(channel, values):
    provider = PROVIDERS[channel]
    if not provider.configured(values):
        raise Invalid(f'{provider.name} 配置不完整，请补齐必填项')
    for key, value in values.items():
        if key == 'webhook':
            if not re.fullmatch(_BOTS[channel], value):
                raise Invalid(f'请填写{provider.name}群机器人的官方 Webhook 地址')
        elif key in ('url', 'server_url'):
            validate_url(value, base=key == 'server_url')
        else:
            pattern, hint = _PATTERN[key]
            if not re.fullmatch(pattern, value):
                raise Invalid(hint)


def validate_change(channel, old, patch, result):
    if not result:
        return
    # 切换接收服务器时，不能把原服务的身份、签名密钥或主题带往新地址。
    address = next((key for key in ('url', 'server_url', 'webhook') if patch.get(key)), None)
    if address and old and old.get(address) != result[address]:
        if any(old.get(k) and not patch.get(k) for k in ('token', 'topic', 'secret')):
            raise Invalid('更换地址需重新填写原来已保存的令牌、主题或签名密钥，或先清除该渠道配置')
    validate_provider(channel, result)
