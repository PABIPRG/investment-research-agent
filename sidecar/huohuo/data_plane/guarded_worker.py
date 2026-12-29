"""Short-lived adapter subprocess. Never send URLs, credentials or payloads in permit requests."""
import contextlib
import io
import json
import socket
import sys
import threading

from .transport import allowed_host


class DirectoryRateLimit(Exception):
    pass


def _http(upstream, permit):
    import requests
    send = requests.adapters.HTTPAdapter.send
    context = threading.local()
    # Reject SDK calls using urllib/pandas or an unguarded thread. Only the checked
    # requests adapter below may open a socket in this disposable process.
    def audit(event, args):
        if event == "socket.connect" and not getattr(context, "authorized", False):
            raise PermissionError("unverified transport")
    sys.addaudithook(audit)
    def guarded(self, request, *args, **kwargs):
        if not allowed_host(request.url, upstream):
            raise ValueError("unexpected upstream")
        permit()
        context.authorized = True
        try:
            response = send(self,request,*args,**kwargs)
        finally:
            context.authorized = False
        if upstream == "mainland" and response.status_code == 429:
            response.close()
            raise DirectoryRateLimit()
        if 300 <= response.status_code < 400:
            response.close()
            raise ValueError("redirect blocked")
        return response
    # Confined to this disposable process, including library-owned pagination.
    requests.adapters.HTTPAdapter.send = guarded


def _bao(payload, permit, *, minute=False):
    from ..market.baostock_daily import HOST, PORT, read_sdk
    import baostock as sdk
    import baostock.common.context as context
    import baostock.common.contants as constants
    import baostock.util.socketutil as sockets
    if (constants.BAOSTOCK_SERVER_IP,constants.BAOSTOCK_SERVER_PORT) != (HOST,PORT):
        raise ValueError("unexpected provider")
    context.apiKey = "0"
    # 长区间分钟线的分页响应与独立分钟读取器使用相同的超时，整次查询仍由父进程限时。
    socket.setdefaulttimeout(8 if minute else 2)
    send = sockets.send_msg
    def guarded(msg):
        permit()
        return send(msg)
    sockets.send_msg = guarded
    if minute:
        from datetime import date
        from ..market.baostock_minute import read_sdk as read_minutes
        return read_minutes(sdk, payload["code"], date.fromisoformat(payload["start"]),
                            date.fromisoformat(payload["end"]), payload["timeframe"])
    return read_sdk(sdk, **payload)


def main():
    channel = sys.stdout
    upstream, kind, payload = json.loads(sys.stdin.buffer.readline(16386))
    lock = threading.Lock()
    def permit():
        with lock:
            channel.write("permit\n")
            channel.flush()
            if sys.stdin.readline() != "ok\n":
                raise ValueError("access stopped")
    with contextlib.redirect_stdout(io.StringIO()):
        if kind in ("baostock","baostock_minute") and upstream == "baostock":
            result = _bao(payload,permit,minute=kind=="baostock_minute")
        elif kind == "mainland" and upstream == "mainland":
            _http(upstream,permit)
            import akshare as ak
            result = []
            # The combined SDK function also queries BSE. Keep exchange access independent.
            board = payload.get("board")
            if board not in (None, "sh", "star", "sz"):
                raise ValueError("unsupported board")
            for key, label in (("sh","主板A股"),("star","科创板")):
                if board and board != key:
                    continue
                frame = ak.stock_info_sh_name_code(symbol=label)
                result.extend({"code":str(code).zfill(6),"name":str(name)}
                              for code,name in zip(frame["证券代码"],frame["证券简称"]))
            if board in (None, "sz"):
                frame = ak.stock_info_sz_name_code(symbol="A股列表")
                result.extend({"code":str(code).zfill(6),"name":str(name)}
                              for code,name in zip(frame["A股代码"],frame["A股简称"]))
        elif kind == "akshare":
            _http(upstream,permit)
            from .akshare_worker import execute_request
            result = execute_request(payload)
        elif kind == "calendar" and upstream == "sina":
            _http(upstream,permit)
            from ..market.calendar import fetch_calendar
            result = fetch_calendar()
        else:
            raise ValueError("unsupported source")
    channel.write("result "+json.dumps(result,ensure_ascii=False,allow_nan=False)+"\n")


if __name__ == "__main__":
    try:
        main()
    except DirectoryRateLimit:
        sys.stdout.write("rate_limited\n")
