"""Bounded first-party requests for the typed, public exchange readers."""
import json

import requests

from ..contracts import ProviderUnavailableError
from ..transport import before_http


def read(url, params=None, *, encoding=None, limit=2_000_000, headers=None, timeout=(3, 7)):
    with requests.Session() as session:
        session.trust_env = False
        before_http(url)
        with session.get(url, params=params, headers=headers, timeout=timeout, allow_redirects=False, stream=True) as r:
            if r.status_code == 429:
                raise ProviderUnavailableError("来源请求限流", code="RATE_LIMITED")
            if r.status_code != 200:
                raise ProviderUnavailableError("公开资料请求失败")
            data = bytearray()
            for part in r.iter_content(65536):
                if len(data) + len(part) > limit:
                    raise ProviderUnavailableError("公开资料响应超出上限")
                data.extend(part)
    return data.decode(encoding) if encoding else json.loads(data)
