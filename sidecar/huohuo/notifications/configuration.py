"""新版通知配置所有者；秘密不返回 UI、不进入审计正文。"""
import re
from ..contracts import Invalid
from .push import bark_settings
from .push.settings import PROVIDERS, validate_change

CHANNELS = {
    'app': '应用内', 'wecom': '企业微信', 'serverchan': 'Server 酱',
    'bark': 'Bark', 'email': '邮件', 'webpush': '浏览器推送',
    **{key: provider.name for key, provider in PROVIDERS.items()},
}
PUSH_KEYS = {'wecom': 'key', 'serverchan': 'sendkey'}
FIELDS = {
    **{channel: (key,) for channel, key in PUSH_KEYS.items()},
    **{key: provider.required + provider.optional for key, provider in PROVIDERS.items()},
    'bark': bark_settings.FIELDS,
    'email': ('host', 'port', 'security', 'username', 'password', 'sender', 'destination'),
}
SECRETS = {'password', *bark_settings.CREDENTIALS} | {
    name for channel, fields in FIELDS.items() if channel not in ('email', 'bark') for name in fields
}
EMAIL_SECURITIES={'auto','ssl','starttls'}

def validate_channels(value):
    if not isinstance(value,list) or not value or any(not isinstance(x,str) or x not in CHANNELS for x in value) or len(set(value))!=len(value):
        raise Invalid('请选择有效且不重复的通知渠道')
    return value

def configured(channel,config):
    if channel=='webpush':return config.get('configured') is True
    if channel == 'bark':
        try:
            bark_settings.validate_bark(config)
            return True
        except Invalid:
            return False
    if channel in PUSH_KEYS:
        return bool(config.get(PUSH_KEYS[channel]))
    if channel in PROVIDERS:
        return PROVIDERS[channel].configured(config)
    return (channel == 'email' and all(config.get(k) for k in ('host', 'port', 'sender', 'destination'))
            and (not config.get('username') or bool(config.get('password'))))

def public_config(channel,config, *, for_settings=False):
    if channel == 'bark':
        # 分组名只回填设置表单，不写入审计。地址与凭据始终只返回已保存标记。
        ready = configured(channel, config)
        return {
            'configured': ready,
            **{k: config[k] for k in bark_settings.OPTIONS if ready and k in config},
            **({'group': config['group']} if for_settings and ready and 'group' in config else {}),
            'secret_saved': {k: bool(config.get(k)) for k in bark_settings.CREDENTIALS
                             if k == 'device_key' or k in config},
        }
    return {
        **{k: config[k] for k in FIELDS[channel] if k in config and k not in SECRETS},
        'configured': configured(channel, config),
        'secret_saved': {k: bool(config.get(k)) for k in FIELDS[channel] if k in SECRETS},
    }

def merge_config(channel,old,patch):
    if not isinstance(patch,dict) or set(patch)-set(FIELDS[channel])-{'clear'}:raise Invalid('渠道配置字段无效')
    if 'clear' in patch:
        if patch['clear'] is not True or len(patch) != 1:raise Invalid('清除配置不能同时填写新值')
        return {}
    result=dict(old)
    for k,v in patch.items():
        if k=='port':
            if type(v) is not int or not 1<=v<=65535:raise Invalid('SMTP 端口必须在 1～65535 之间')
        elif k=='security':
            if not isinstance(v,str) or v not in EMAIL_SECURITIES:raise Invalid('SMTP 加密方式无效，仅支持 auto、ssl 或 starttls')
        elif not isinstance(v,str) or len(v)>1000 or '\n' in v or '\r' in v:raise Invalid('渠道字段格式无效')
        if k in SECRETS and v=='':continue
        result[k]=v
    if channel == 'bark':
        return bark_settings.merge_bark(old, patch, result) if patch else result
    if channel in PROVIDERS:
        validate_change(channel, old, patch, result)
    elif channel in PUSH_KEYS:
        key=result.get(PUSH_KEYS[channel],'')
        if key and not re.fullmatch(r'[A-Za-z0-9_-]{1,256}',key):raise Invalid('请填写渠道密钥本身，不要填写完整网址')
    else:
        result={'host':'','port':587,'security':'auto','username':'','password':'','sender':'','destination':'',**result}
        if result['security'] not in EMAIL_SECURITIES:result['security']='auto'
        if result['host'] and not re.fullmatch(r'[A-Za-z0-9.-]{1,253}',result['host']):raise Invalid('SMTP 主机格式无效')
        for field in ('sender','destination'):
            if result[field] and not re.fullmatch(r'[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+',result[field]):raise Invalid('请填写单个有效邮件地址')
    return result
