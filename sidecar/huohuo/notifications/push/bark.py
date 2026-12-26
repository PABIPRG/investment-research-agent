"""Bark 官方推送。密钥只放在 JSON 中，不跟随重定向或回显服务端原文。"""
import requests

from ..delivery import DeliveryError, DeliverySuppressed


class BarkAdapter:
    def __init__(self, *, device_key: str | None):
        self.device_key = device_key

    def send(self, job: dict) -> None:
        if not self.device_key:
            raise DeliverySuppressed('channel_not_configured', 'Bark 尚未配置设备密钥')
        payload = {'device_key': self.device_key, 'title': job['title'], 'body': job['content']}
        if job.get('return_url'):
            payload['url'] = job['return_url']
        try:
            response = requests.post(
                'https://api.day.app/push', json=payload, timeout=(3, 8), allow_redirects=False,
            )
            code = response.status_code
            if code == 200:
                data = response.json()
                code = data.get('code') if isinstance(data, dict) else None
                if type(code) is int and code == 200:
                    return
        except requests.ConnectTimeout:
            raise DeliveryError('bark_connect_timeout', retryable=True, outcome_uncertain=False) from None
        except (requests.RequestException, ValueError):
            raise DeliveryError('bark_unknown', retryable=False, outcome_uncertain=True) from None

        if type(code) is int and code == 429:
            raise DeliveryError('bark_rate_limited', retryable=True, outcome_uncertain=False)
        if type(code) is int and 400 <= code < 500 and code != 408:
            raise DeliveryError('bark_rejected', retryable=False, outcome_uncertain=False)
        # 超时、网关错误或无法识别的回执不能证明未受理。
        raise DeliveryError('bark_unknown', retryable=False, outcome_uncertain=True)
