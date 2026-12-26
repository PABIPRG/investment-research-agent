"""受控的单次 HTTPS 投递。配置时不联网，发送时只连接本次核准的公网地址。"""
from concurrent.futures import Future
from contextlib import closing, suppress
from email.utils import parsedate_to_datetime
import http.client
import ipaddress
import json
import math
import re
import socket
import ssl
from threading import BoundedSemaphore, Thread, Timer
from time import monotonic, time
from urllib.parse import urlencode, urlsplit

import certifi

from ...contracts import Invalid
from ..delivery import DeliveryError

MAX_RECEIPT = 65536
DNS_TIMEOUT = 3
CONNECT_TIMEOUT = 3
RESPONSE_TIMEOUT = 8
_dns_slots = BoundedSemaphore(4)


class _HeaderStream:
    """HTTP 首部必须以空行结束。标准库也会接受对端提前断开时的文件结束符。"""

    def __init__(self, source):
        self.source = source
        self.remaining = MAX_RECEIPT

    def readline(self, limit=-1):
        line = self.source.readline(limit)
        self.remaining -= len(line)
        if not line or self.remaining < 0:
            raise http.client.HTTPException('incomplete or oversized response headers')
        return line

    def close(self):
        self.source.close()


class _PushResponse(http.client.HTTPResponse):
    def begin(self):
        source = self.fp
        self.fp = _HeaderStream(source)
        try:
            super().begin()
        finally:
            if self.fp is not None:
                self.fp = source


def _check_address(address):
    ip = ipaddress.ip_address(address)
    if (not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback
            or ip.is_link_local or ip.is_unspecified or '%' in address):
        raise ValueError()
    if ip.version == 6 and (ip.is_site_local or ip.ipv4_mapped or ip.sixtofour or ip.teredo
                            or ip in ipaddress.ip_network('64:ff9b::/96')):
        raise ValueError()
    return str(ip)


def validate_url(value, *, base=False):
    # 与自定义资料源共用静态检查，提醒渠道从不开放本地网络。
    from ...data_plane.providers.http_custom import validate_custom_endpoint_url

    try:
        validate_custom_endpoint_url(value, resolver=None)
        url = urlsplit(value)
        host = url.hostname
        authority = (f'[{host}]' if ':' in host else host) + (f':{url.port}' if url.port is not None else '')
        if (url.netloc.lower() != authority or not value.isascii() or '\\' in value or '#' in value or '\x7f' in value
                or url.netloc.endswith(':') or url.port == 0 or url.path.startswith('//')
                or (base and '?' in value)):
            raise ValueError()
        if ':' in host or re.fullmatch(r'[0-9.]+', host):
            _check_address(host)
        elif (not re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}', host)
              or host.endswith(('.local', '.localhost', '.internal', '.home.arpa', '.localdomain'))
              or len(host) > 253):
            raise ValueError()
        return url
    except (Invalid, AttributeError, ValueError, TypeError):
        raise Invalid('请填写有效的公网 HTTPS 服务地址，不能包含身份信息、片段或内网地址') from None


def _resolve(host, port):
    # 系统解析可能超过 socket 超时。后台线程只能查地址，永远不能投递。
    result = Future()

    def lookup():
        try:
            result.set_result(socket.getaddrinfo(host, port, type=socket.SOCK_STREAM))
        except Exception as error:
            result.set_exception(error)
        finally:
            _dns_slots.release()

    try:
        if not _dns_slots.acquire(blocking=False):
            raise TimeoutError()
        try:
            Thread(target=lookup, daemon=True).start()
        except RuntimeError:
            _dns_slots.release()
            raise
        rows = result.result(timeout=DNS_TIMEOUT)
        # 任一结果不安全都拒绝。不能在校验后再用原域名建连。
        addresses = list(dict.fromkeys(_check_address(row[4][0]) for row in rows))
        if not addresses:
            raise ValueError()
        return addresses
    except (OSError, RuntimeError):
        raise DeliveryError('push_connect_failed', retryable=True, outcome_uncertain=False) from None
    except ValueError:
        raise DeliveryError('push_unsafe_target', retryable=False, outcome_uncertain=False) from None


def _connect(host, port, addresses):
    # 标准库单次连接不会将含令牌的请求路径写入连接池日志。
    context = ssl.create_default_context(cafile=certifi.where())
    deadline = monotonic() + CONNECT_TIMEOUT
    for ip in addresses:
        remaining = deadline - monotonic()
        if remaining <= 0:
            break
        try:
            with socket.socket(socket.AF_INET6 if ':' in ip else socket.AF_INET, socket.SOCK_STREAM) as tcp:
                tcp.settimeout(remaining)
                tcp.connect((ip, port))
                tcp.settimeout(max(.01, deadline - monotonic()))
                conn = http.client.HTTPSConnection(host, port, context=context)
                conn.response_class = _PushResponse
                conn.set_debuglevel(0)
                conn.auto_open = False  # 即使套接字关闭也不能退回原域名重连。
                conn.sock = context.wrap_socket(tcp, server_hostname=host)
                return conn
        except ssl.SSLError:
            raise DeliveryError('push_tls_failed', retryable=False, outcome_uncertain=False) from None
        except OSError:
            continue  # 仅在写入 HTTP 请求之前可尝试同一主机的下一个已校验地址。
    raise DeliveryError('push_connect_failed', retryable=True, outcome_uncertain=False)


def _stop_waiting(sock):
    with suppress(OSError):
        sock.shutdown(socket.SHUT_RDWR)


def _retry_after(value):
    if not isinstance(value, str):
        return 0
    if re.fullmatch(r'[0-9]{1,10}', value):
        return int(value)
    try:
        return max(0, math.ceil(parsedate_to_datetime(value).timestamp() - time()))
    except (ValueError, OSError, OverflowError, TypeError):
        return 0


def post(url, payload, *, headers=None, form=False, status_only=False):
    """固定目标 IP，原域名用于 Host、SNI 和证书核对。无代理、重定向或隐式重试。"""
    try:
        parts = validate_url(url)
    except Invalid:
        raise DeliveryError('push_unsafe_target', retryable=False, outcome_uncertain=False) from None
    host, port = parts.hostname, parts.port or 443
    addresses = _resolve(host, port)
    body = urlencode(payload) if form else json.dumps(payload, ensure_ascii=False)
    mime = 'application/x-www-form-urlencoded' if form else 'application/json'
    target = (parts.path or '/') + ('?' + parts.query if parts.query else '')
    with closing(_connect(host, port, addresses)) as conn:
        # 单次 read 超时不足以阻止对端持续缓慢写入响应头或正文。
        conn.sock.settimeout(RESPONSE_TIMEOUT)
        timer = Timer(RESPONSE_TIMEOUT, _stop_waiting, args=(conn.sock,))
        timer.daemon = True
        deadline = monotonic() + RESPONSE_TIMEOUT
        timer.start()
        try:
            conn.request('POST', target, body=body.encode(), headers={
                'Host': parts.netloc, 'Content-Type': mime, 'Connection': 'close', **(headers or {}),
            })
            with closing(conn.getresponse()) as response:
                if monotonic() >= deadline or response.headers.defects:
                    raise TimeoutError()
                status = response.status
                delay = _retry_after(response.getheader('Retry-After')) if status == 429 else 0
                if status_only or status not in (200, 429):
                    return status, None, delay
                raw = response.read(MAX_RECEIPT + 1)
                if monotonic() >= deadline:
                    raise TimeoutError()
                if len(raw) > MAX_RECEIPT or (response.length is not None and response.length != 0):
                    return status, None, delay
                try:
                    return status, json.loads(raw), delay
                except (ValueError, RecursionError):
                    return status, None, delay
        except (http.client.HTTPException, OSError, ValueError, RecursionError):
            # 请求开始后，异常中可能含令牌、消息或地址，也无法排除对端已受理。
            raise DeliveryError('push_unknown', retryable=False, outcome_uncertain=True) from None
        finally:
            timer.cancel()
