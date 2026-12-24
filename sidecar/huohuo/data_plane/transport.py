"""Only the sidecar owns the execution and database. A child requests a permit per page."""
from __future__ import annotations

import json
import subprocess
import sys
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path
from urllib.parse import urlsplit

from ..market.process import utf8_process_env
from .contracts import ProviderUnavailableError

_ACTIVE = ContextVar("data_source_transport", default=None)
_DOMAINS = {
    "sina": ("sina.com.cn","sina.com","sina.cn","sinajs.cn"),
    "cninfo": ("cninfo.com.cn",), "eastmoney": ("eastmoney.com",),
    "mainland": ("sse.com.cn","szse.cn"), "bse": ("bse.cn",), "hkex": ("hkex.com.hk",),
    "cls": ("cls.cn",), "tencent": ("gtimg.cn","qq.com"),
    "cnindex": ("cnindex.com.cn",),
    "ths": ("10jqka.com.cn",), "csindex": ("csindex.com.cn",),
    "legu": ("legulegu.com",), "chinabond": ("chinabond.com.cn",),
    "baidu": ("gushitong.baidu.com",), "cctv": ("cctv.com","cctv.cntv.cn"),
}


def allowed_host(url, upstream):
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    return (parsed.scheme in ("http","https") and parsed.username is None and parsed.password is None
            and parsed.port in (None,80,443) and any(host == d or host.endswith("."+d)
                                                    for d in _DOMAINS.get(upstream, ())))


def custom_endpoint_allowed(url):
    """Built-in upstreams must retain their switches even when given another name."""
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").encode("idna").decode("ascii").lower().rstrip(".")
        return bool(host and not (parsed.username or parsed.password or parsed.query or parsed.fragment)
                    and not any(host == d or host.endswith("." + d)
                                for domains in _DOMAINS.values() for d in domains))
    except (ValueError, UnicodeError, AttributeError):
        return False


def before_custom(provider_id):
    current = _ACTIVE.get()
    if current:
        if current[0] != provider_id:
            raise ProviderUnavailableError("自定义接口与约定不符", code="SOURCE_CHANGED")
        current[1]()


@contextmanager
def transport(upstream, check, acquire):
    """The first token is already reserved by the gateway. Charge every further send."""
    first = True
    lock = threading.Lock()

    def permit():
        nonlocal first
        with lock:
            if not first:
                acquire()
            check()
            first = False

    token = _ACTIVE.set((upstream,permit))
    try:
        yield
    finally:
        _ACTIVE.reset(token)


def active():
    return _ACTIVE.get() is not None


def before_http(url):
    active = _ACTIVE.get()
    if active:
        if not allowed_host(url,active[0]):
            raise ProviderUnavailableError("实际上游未约定", code="SOURCE_CHANGED")
        active[1]()


def guarded_worker(kind, payload, *, timeout=15, limit=2_000_000):
    active = _ACTIVE.get()
    if not active:
        raise ProviderUnavailableError("缺少来源执行上下文", code="SOURCE_CHANGED")
    upstream, permit = active
    data = json.dumps([upstream,kind,payload],ensure_ascii=False).encode()
    if len(data) > 16384:
        raise ProviderUnavailableError("请求超出大小限制")
    env = utf8_process_env(PYTHONPATH=str(Path(__file__).resolve().parents[2]))
    with subprocess.Popen([sys.executable,"-m","huohuo.data_plane.guarded_worker"],
                          env=env, stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as proc:
        expired = threading.Event()
        def stop():
            expired.set()
            proc.kill()
        watchdog = threading.Timer(timeout,stop)
        watchdog.daemon = True
        watchdog.start()
        try:
            proc.stdin.write(data+b"\n")
            proc.stdin.flush()
            for _ in range(256):
                line = proc.stdout.readline(limit+2)
                if line == b"permit\n":
                    permit()
                    proc.stdin.write(b"ok\n")
                    proc.stdin.flush()
                elif line == b"rate_limited\n" and upstream == "mainland":
                    raise ProviderUnavailableError("来源请求限流", code="RATE_LIMITED")
                elif line.startswith(b"result ") and line.endswith(b"\n") and len(line) <= limit:
                    result = json.loads(line[7:])
                    if proc.wait() == 0:
                        return result
                    break
                else:
                    break
        except (OSError,ValueError):
            pass
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()
        if expired.is_set():
            raise ProviderUnavailableError("隔离查询超时", code="SUBPROCESS_TIMEOUT")
        raise ProviderUnavailableError("隔离查询未能完整返回", code="SUBPROCESS_FAILED")
