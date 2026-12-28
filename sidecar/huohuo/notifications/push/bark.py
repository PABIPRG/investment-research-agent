"""Bark 单设备推送。加密时将标题、正文、分组和回访链接全部置于密文中。"""
import base64
import json
import secrets

import requests

from ...contracts import Invalid
from ..delivery import DeliveryError, DeliverySuppressed
from .bark_settings import validate_bark
from .transport import post


def _encrypt(message, config):
    from cryptography.hazmat.primitives import padding
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    key = config['encryption_key'].encode('ascii')
    data = json.dumps(message, ensure_ascii=False, separators=(',', ':')).encode()
    mode = config['encryption'].split('-')[-1]
    # Bark 接受原始 UTF-8 字符串 IV。GCM 使用密文与 16 字节标签拼接的格式。
    if mode == 'gcm':
        iv = secrets.token_urlsafe(9)
        encrypted = AESGCM(key).encrypt(iv.encode(), data, None)
    else:
        if mode == 'cbc':
            iv = secrets.token_urlsafe(12)
            block = modes.CBC(iv.encode())
        elif mode == 'ecb':
            iv = None  # 仅兼容在 Bark 中明确选择 ECB 的设备。
            block = modes.ECB()
        else:
            raise ValueError('unsupported Bark mode')
        pad = padding.PKCS7(128).padder()
        cipher = Cipher(algorithms.AES(key), block).encryptor()
        encrypted = cipher.update(pad.update(data) + pad.finalize()) + cipher.finalize()
    result = {'ciphertext': base64.b64encode(encrypted).decode('ascii')}
    if iv:
        result['iv'] = iv
    return result


def _post(config, payload):
    if config.get('server') == 'custom':
        headers = {}
        if config.get('auth') == 'basic':
            pair = config['auth_username'] + ':' + config['auth_password']
            headers['Authorization'] = 'Basic ' + base64.b64encode(pair.encode()).decode('ascii')
        return post(config['server_url'].rstrip('/') + '/push', payload, headers=headers)
    # 官方入口保留原有连接方式。自建服务一律走固定公网 IP 的受控传输。
    try:
        response = requests.post(
            'https://api.day.app/push', json=payload, timeout=(3, 8), allow_redirects=False,
        )
        return response.status_code, response.json() if response.status_code == 200 else None, 0
    except requests.ConnectTimeout:
        raise DeliveryError('bark_connect_timeout', retryable=True, outcome_uncertain=False) from None
    except (requests.RequestException, ValueError):
        raise DeliveryError('bark_unknown', retryable=False, outcome_uncertain=True) from None


class BarkAdapter:
    def __init__(self, config: dict):
        self.config = config

    def send(self, job: dict) -> None:
        try:
            validate_bark(self.config)
        except Invalid:
            raise DeliverySuppressed('channel_not_configured', '请核对 Bark 配置') from None
        message = {'title': job['title'], 'body': job['content']}
        if self.config.get('group'):
            message['group'] = self.config['group']
        if job.get('return_url'):
            message['url'] = job['return_url']
        if self.config.get('encryption', 'none') != 'none':
            try:
                message = _encrypt(message, self.config)
            except Exception:
                # 即便依赖或随机数源不可用，也不能退回明文投递。
                raise DeliveryError('bark_encryption_failed', retryable=False, outcome_uncertain=False) from None
        code, data, delay = _post(self.config, {'device_key': self.config['device_key'], **message})
        if code == 200:
            code = data.get('code') if isinstance(data, dict) else None
            if type(code) is int and code == 200:
                return

        if type(code) is int and code == 429:
            raise DeliveryError('bark_rate_limited', retryable=delay <= 86400,
                                outcome_uncertain=False, retry_after=delay)
        if type(code) is int and code in (401, 403) and self.config.get('server') == 'custom':
            raise DeliveryError('bark_auth_failed', retryable=False, outcome_uncertain=False)
        if type(code) is int and 400 <= code < 500 and code != 408:
            raise DeliveryError('bark_rejected', retryable=False, outcome_uncertain=False)
        # 超时、网关错误或无法识别的回执不能证明未受理。
        raise DeliveryError('bark_unknown', retryable=False, outcome_uncertain=True)
