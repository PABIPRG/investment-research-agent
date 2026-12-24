"""固定公开来源的有限读取；TLS 校验不降级，不接受调用方 URL。"""
import json
import logging
import time
from urllib.parse import parse_qsl, urljoin, urlsplit

import requests

HOSTS = {"push2.eastmoney.com", "push2his.eastmoney.com", "hq.sinajs.cn",
         "vip.stock.finance.sina.com.cn", "zhibo.sina.com.cn", "www.cls.cn",
         "np-listapi.eastmoney.com", "quotes.sina.cn", "finance.sina.com.cn",
         "api-one.wallstcn.com", "www.ithome.com", "news.google.com", "qt.gtimg.cn"}
DELAYED_QUOTE = "https://push2delay.eastmoney.com/api/qt/ulist.np/get"
DIAGNOSTIC_PREFIX = "huohuo-market-source: "


def log_source_failure(label, exc):
    """运维诊断只进入服务日志，不进入用户资料或模型上下文。"""
    logging.getLogger("huohuo.market").warning("%s%s", DIAGNOSTIC_PREFIX, source_failure(label, exc))


class SourceReadError(ValueError):
    """仅保存程序核验的来源诊断，不携带响应正文、凭据或任意跳转 URL。"""
    def __init__(self, host, reason, *, status=None, delayed_quote=False, redirect_host=None):
        self.host, self.reason, self.status = host, reason, status
        self.delayed_quote = delayed_quote
        self.redirect_host = redirect_host
        super().__init__(f"{host}: {reason}" + (f" (HTTP {status})" if status else ""))


def _delayed_quote_redirect(url, params, location):
    if not isinstance(location, str) or not location or len(location) > 4096:
        return False
    original = urlsplit(requests.Request("GET", url, params=params).prepare().url)
    try:
        target = urlsplit(urljoin(url, location))
    except ValueError:
        return False
    expected = urlsplit(DELAYED_QUOTE)
    return (original.scheme == "https" and original.netloc == "push2.eastmoney.com"
            and original.path == expected.path and target.scheme == "https"
            and target.netloc == expected.netloc and target.path == expected.path
            and not target.fragment
            and sorted(parse_qsl(target.query, keep_blank_values=True))
            == sorted(parse_qsl(original.query, keep_blank_values=True)))


def source_failure(label, exc):
    """构造脱敏的内部诊断，不凭错误码推断 IP 封禁。"""
    if isinstance(exc, SourceReadError):
        reasons = {"redirect": "来源重定向未采用", "forbidden": "访问被拒绝，原因尚未确认",
                   "rate_limited": "上游限流", "server_error": "上游服务异常",
                   "http_status": "上游响应状态异常", "invalid_json": "响应格式不是有效 JSON"}
        detail = reasons.get(exc.reason, "来源响应异常")
        if exc.redirect_host == "push2delay.eastmoney.com":
            detail += "，目标为 push2delay.eastmoney.com 延迟源，仅可核验盘后收盘参考"
        status = f"，HTTP {exc.status}" if exc.status else ""
        return f"{label}暂不可用（{exc.host}：{detail}{status}）"
    if isinstance(exc, (requests.Timeout, TimeoutError)):
        detail = "请求超时"
    elif isinstance(exc, requests.exceptions.SSLError):
        detail = "TLS 校验或握手失败"
    elif isinstance(exc, (requests.ConnectionError, OSError)):
        detail = "网络连接失败"
    elif isinstance(exc, ValueError):
        detail = "响应格式或字段异常"
    else:
        detail = "来源处理失败"
    return f"{label}暂不可用（{detail}）"


def read(url, params=None, *, encoding="utf-8", referer=None, timeout=(3, 5), retry_timeouts=False, retry_connections=True):
    parsed = urlsplit(url)
    # 延迟源仅开放固定报价端点；不扩大其他查询的域名/路径范围。
    allowed = parsed.hostname in HOSTS or url == DELAYED_QUOTE
    if parsed.scheme != "https" or not allowed or parsed.username or parsed.port or parsed.fragment:
        raise ValueError("market source is not allowed")
    headers = {"User-Agent": "Mozilla/5.0", "Accept": "application/json,text/plain,*/*"}
    if referer:
        headers["Referer"] = referer
    # 默认只重试建连失败（含 ConnectTimeout）；读超时重试通常仍会超时，还会顶到上层硬截止。
    # 报价类小响应可以显式开启 retry_timeouts，把一次读超时也算作可重试。
    transient = (requests.ConnectionError, requests.Timeout) if retry_timeouts else (requests.ConnectionError,)
    for attempt in (0, 1):
        from ..data_plane.transport import before_http
        before_http(url)
        try:
            with requests.get(url, params=params, headers=headers, timeout=timeout, stream=True, allow_redirects=False) as response:
                if response.status_code != 200:
                    status = response.status_code
                    reason = ("redirect" if status in {301, 302, 303, 307, 308} else "forbidden" if status == 403
                              else "rate_limited" if status == 429 else "server_error" if status >= 500
                              else "http_status")
                    location = response.headers.get("Location")
                    delayed = reason == "redirect" and _delayed_quote_redirect(url, params, location)
                    redirect_host = None
                    if reason == "redirect" and isinstance(location, str) and len(location) <= 4096:
                        try:
                            host = urlsplit(urljoin(url, location)).hostname
                            if host == "push2delay.eastmoney.com":
                                redirect_host = host
                        except ValueError:
                            pass
                    raise SourceReadError(parsed.hostname, reason, status=status, delayed_quote=delayed,
                                          redirect_host=redirect_host)
                chunks, length = [], 0
                for chunk in response.iter_content(64 * 1024):
                    length += len(chunk)
                    if length > 2_000_000:
                        raise ValueError("market source response exceeds bound")
                    chunks.append(chunk)
                return b"".join(chunks).decode(encoding, errors="replace")
        except transient:
            # 这些公开站点偶发握手/读超时；只重试一次，仍失败就按来源不可用上报。
            if attempt or not retry_connections:
                raise
            time.sleep(0.25)


def read_json(url, params=None, **kwargs):
    raw = read(url, params, **kwargs)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        raise SourceReadError(urlsplit(url).hostname, "invalid_json") from None
