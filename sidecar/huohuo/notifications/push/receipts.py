"""明确受理才返回。错误只带稳定代码，不转述可能含凭据的响应。"""
import re

from ..delivery import DeliveryError


def _integer(data, key):
    number = data.get(key)
    return number if type(number) is int else None


def _reject(code='push_rejected'):
    raise DeliveryError(code, retryable=False, outcome_uncertain=False)


def _limited(delay=0):
    # 超过普通提醒的最长寿命时不安排补发。
    if delay > 86400:
        _reject('push_limited')
    raise DeliveryError('push_limited', retryable=True, outcome_uncertain=False, retry_after=delay)


def _unknown():
    raise DeliveryError('push_unknown', retryable=False, outcome_uncertain=True)


def check_receipt(channel, config, status, data, delay):
    if channel == 'telegram' and isinstance(data, dict) and isinstance(data.get('parameters'), dict):
        delay = max(delay, _integer(data['parameters'], 'retry_after') or 0)
    if status == 429:
        if channel == 'pushover':
            _reject('pushover_quota')
        if channel == 'pushplus':
            _reject('pushplus_quota')
        _limited(max(delay, 600 if channel == 'dingtalk' else 0))
    if 400 <= status < 500 and status != 408:
        _reject()
    if channel == 'webhook' and 200 <= status < 300:
        return
    if status != 200 or not isinstance(data, dict):
        _unknown()

    code = _integer(data, 'code')
    if channel == 'wxpusher':
        results = data.get('data')
        if code in (1001, 1002):
            _reject()
        if (code == 1000 and isinstance(results, list) and len(results) == 1
                and isinstance(results[0], dict)):
            target_code = _integer(results[0], 'code')
            if target_code == 1000 and data.get('success', True) is True:
                return
            if target_code is not None and target_code != 1000:
                _reject()
    elif channel == 'feishu':
        if 'code' not in data:
            code = _integer(data, 'StatusCode')
        elif 'StatusCode' in data and _integer(data, 'StatusCode') != code:
            _unknown()
        if code == 0:
            return
        if code == 11232:
            _limited()
        if code is not None:
            _reject('bot_rejected')
    elif channel == 'dingtalk':
        # 官方字段表用数字，实际回执和官方示例也会返回十进制字符串。
        raw = data.get('errcode')
        error = int(raw) if isinstance(raw, str) and re.fullmatch(r'-1|0|[1-9][0-9]{0,9}', raw) else _integer(data, 'errcode')
        if error == 0:
            return
        if error == -1:
            raise DeliveryError('bot_busy', retryable=True, outcome_uncertain=False)
        if error in (130101, 410100):
            _limited(600)
        if error is not None:
            _reject('bot_rejected')
    elif channel == 'telegram':
        result = data.get('result')
        if (data.get('ok') is True and isinstance(result, dict)
                and _integer(result, 'message_id') is not None and 'error_code' not in data):
            return
        if data.get('ok') is False:
            error = _integer(data, 'error_code')
            if error == 429:
                _limited(delay)
            if error and 400 <= error < 500 and error != 408:
                _reject()
    elif channel == 'pushplus':
        serial = data.get('data')
        if code == 200 and isinstance(serial, str) and serial.strip():
            return
        if code in (888, 900):
            _reject('pushplus_quota')
        if code == 905:
            _reject('pushplus_identity')
        if code in (302, 401, 403, 404, 600, 805, 903, 999):
            _reject()
    elif channel == 'ntfy':
        if (isinstance(data.get('id'), str) and data['id'].strip()
                and data.get('event') == 'message' and data.get('topic') == config['topic']):
            return
    elif channel == 'pushover':
        if _integer(data, 'status') == 1:
            return
        if _integer(data, 'status') == 0:
            _reject()
    elif channel == 'gotify':
        if (_integer(data, 'id') or 0) > 0:
            return
    _unknown()
