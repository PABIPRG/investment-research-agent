"""Bark 配置。旧的单设备配置继续使用官方服务，不指定消息分组。"""
import re

from ...contracts import Invalid
from .transport import validate_url


OPTIONS = ('server', 'auth', 'encryption')
CREDENTIALS = ('device_key', 'server_url', 'auth_username', 'auth_password', 'encryption_key')
FIELDS = OPTIONS + CREDENTIALS + ('group',)
KEY_BYTES = {f'aes-{bits}-{mode}': bits // 8
             for bits in (128, 192, 256) for mode in ('gcm', 'cbc', 'ecb')}


def _group(value):
    name = value.strip()
    if len(name) > 64 or re.search(r'[\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]', value):
        raise Invalid('Bark 消息分组限 64 个字符，不能包含换行或控制字符')
    return name


def validate_bark(values):
    """校验合并后的完整目标，投递前也要拒绝损坏的配置。"""
    if (set(values) - set(FIELDS)
            or any(not isinstance(v, str) or not v or len(v) > 1000
                   or re.search(r'[\x00-\x1f\x7f]', v) for v in values.values())):
        raise Invalid('Bark 设置格式无效')
    if 'group' in values and _group(values['group']) != values['group']:
        raise Invalid('Bark 消息分组格式无效')
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,256}', values.get('device_key', '')):
        raise Invalid('请填写 Bark 设备密钥')
    server = values.get('server', 'official')
    if server == 'custom':
        url = validate_url(values.get('server_url', ''), base=True)
        if re.search(r'/(?:\.|%2e){1,2}(?=/|$)', url.path, re.I):
            raise Invalid('Bark 服务根地址不能包含相对路径段')
        if url.hostname == 'api.day.app':
            raise Invalid('请在官方服务选项下使用 api.day.app')
    elif server != 'official' or 'server_url' in values:
        raise Invalid('请核对 Bark 服务类型与地址')
    auth = values.get('auth', 'none')
    if auth == 'basic':
        if (server != 'custom' or not values.get('auth_username', '').strip()
                or ':' in values['auth_username'] or not values.get('auth_password')):
            raise Invalid('请填写自建服务的用户名和密码，用户名不能包含冒号')
    elif auth != 'none' or 'auth_username' in values or 'auth_password' in values:
        raise Invalid('请核对 Bark 访问认证方式')
    encryption = values.get('encryption', 'none')
    if encryption == 'none' and 'encryption_key' not in values:
        return
    length = KEY_BYTES.get(encryption)
    if not length:
        raise Invalid('请核对 Bark 推送加密方式')
    key = values.get('encryption_key', '')
    if not key.isascii() or len(key) != length:
        raise Invalid(f'Bark 加密密钥需为 {length} 个 ASCII 字符')


def merge_bark(old, patch, result):
    if 'group' in patch:
        group = _group(patch['group'])
        if group:
            result['group'] = group
        else:
            result.pop('group', None)
    # 关闭选项时删除对应凭据。凭据留空表示沿用，不能隐式解除加密。
    for option, default, keys in (
        ('server', 'official', ('server_url', 'auth', 'auth_username', 'auth_password')),
        ('auth', 'none', ('auth_username', 'auth_password')),
        ('encryption', 'none', ('encryption_key',)),
    ):
        if patch.get(option) == default:
            result.pop(option, None)
            for key in keys:
                if patch.get(key) and not (key == 'auth' and patch[key] == 'none'):
                    raise Invalid('Bark 设置与所选模式不匹配')
                result.pop(key, None)
    if not result:
        return {}
    if result.get('server_url'):
        result['server_url'] = result['server_url'].rstrip('/')
    if old:
        moved = old.get('server_url') != result.get('server_url')
        if moved and not patch.get('device_key'):
            raise Invalid('更换 Bark 服务器需重新填写设备密钥')
        if result.get('auth') == 'basic':
            if moved and not patch.get('auth_username'):
                raise Invalid('更换 Bark 服务器需重新填写访问凭据')
            if (moved or old.get('auth_username') != result.get('auth_username')) and not patch.get('auth_password'):
                raise Invalid('更换 Bark 服务器或用户名需重新填写密码')
        if (result.get('encryption') and not patch.get('encryption_key') and
                (moved or old.get('device_key') != result.get('device_key')
                 or old.get('encryption') != result.get('encryption'))):
            raise Invalid('更换 Bark 服务器、设备或加密方式需重新填写加密密钥')
    validate_bark(result)
    return result
