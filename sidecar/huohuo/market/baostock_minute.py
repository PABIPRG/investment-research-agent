"""Baostock 30 分钟历史线适配器。

公开 SDK 只允许连接固定匿名端点；不接收凭据、任意主机或任意查询。
返回的 ``time`` 是区间结束标签（例如 10:00 表示 09:30–10:00），适配器
原样保留该口径，不把未完成的盘中区间伪装成完整 K 线。
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import socket
import subprocess
import sys
import threading
import time
from datetime import date, datetime

from .baostock_daily import HOST, PORT, symbol
from .contracts import CN, security_code

DEADLINE = 40
FIELDS = ("date", "time", "code", "open", "high", "low", "close", "volume", "amount", "adjustflag")
# 策略回测的上限为 1095 个自然日；30 分钟约 8 根/交易日，留足节假日与源端新增根数。
MAX_ROWS = 8_000
SUPPORTED = {"30m": "30"}
ADJUSTMENTS = {"2": "qfq", "3": "none"}


def _number(value, field):
    if type(value) is bool:
        raise ValueError(f"invalid {field}")
    parsed = float(value)
    if parsed != parsed or parsed in (float("inf"), float("-inf")):
        raise ValueError(f"invalid {field}")
    if parsed < (0 if field == "volume" else 1e-12):
        raise ValueError(f"invalid {field}")
    return parsed


def _timestamp(day, raw):
    parsed = datetime.strptime(raw, "%Y%m%d%H%M%S%f")
    if parsed.strftime("%Y-%m-%d") != day:
        raise ValueError("Baostock minute date/time mismatch")
    # CN 是固定 UTC+8；返回带时区时间，策略层不会猜本地时区。
    return parsed.replace(tzinfo=CN).isoformat()


def _read_rows(sdk, sym, start, end, frequency, adjustment):
    result = sdk.query_history_k_data_plus(
        sym,
        ",".join(FIELDS),
        start_date=start.isoformat(),
        end_date=end.isoformat(),
        frequency=frequency,
        adjustflag=adjustment,
    )
    if result.error_code != "0":
        raise ValueError("Baostock minute query unavailable")
    rows = []
    for _ in range(MAX_ROWS + 1):
        if not result.next():
            break
        values = result.get_row_data()
        if len(values) != len(FIELDS):
            raise ValueError("Baostock minute shape mismatch")
        row = dict(zip(FIELDS, values))
        if row["code"] != sym or row["adjustflag"] != adjustment:
            raise ValueError("Baostock minute identity/adjustment mismatch")
        day = date.fromisoformat(row["date"])
        if not start <= day <= end:
            raise ValueError("Baostock minute outside requested window")
        rows.append({
            "timestamp": _timestamp(row["date"], row["time"]),
            "open": _number(row["open"], "open"),
            "high": _number(row["high"], "high"),
            "low": _number(row["low"], "low"),
            "close": _number(row["close"], "close"),
            "volume": _number(row["volume"], "volume"),
        })
    else:
        raise ValueError("Baostock minute row limit exceeded")
    if result.error_code != "0":
        raise ValueError("Baostock minute pagination failed")
    return rows


def read_sdk(sdk, code, start, end, timeframe="30m", *, adjustment="2"):
    """在隔离子进程中使用公开 SDK；供假 SDK 单测和正式 worker 共用。"""
    if timeframe not in SUPPORTED:
        raise ValueError("Baostock 只接入了 30 分钟历史线")
    if adjustment not in ADJUSTMENTS:
        raise ValueError("unsupported Baostock adjustment")
    if not isinstance(start, date) or not isinstance(end, date) or start > end:
        raise ValueError("invalid Baostock minute window")
    if (end - start).days > 1095:
        raise ValueError("Baostock minute window exceeds 1095 days")
    sym = symbol(security_code(code))
    logged_in = False
    try:
        login = sdk.login(user_id="anonymous", password="123456")
        if login.error_code != "0":
            raise ValueError("Baostock public anonymous login unavailable")
        logged_in = True
        return _read_rows(sdk, sym, start, end, SUPPORTED[timeframe], adjustment)
    finally:
        if logged_in:
            sdk.logout()


def fetch(code, start, end, timeframe="30m", *, adjustment="2"):
    """有界子进程调用。失败统一抛出 ValueError，由行情编排决定是否明确回退。"""
    security_code(code)
    if timeframe not in SUPPORTED:
        raise ValueError("Baostock 只接入了 30 分钟历史线")
    if adjustment not in ADJUSTMENTS:
        raise ValueError("unsupported Baostock adjustment")
    if not isinstance(start, date) or not isinstance(end, date) or start > end:
        raise ValueError("invalid Baostock minute window")
    if (end - start).days > 1095:
        raise ValueError("Baostock minute window exceeds 1095 days")
    request = {
        "code": code,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "timeframe": timeframe,
        "adjustment": adjustment,
    }
    # 匿名公共服务偶尔会短暂限频。只重试一次、让出 1.2 秒，不无限重发。
    for attempt in range(2):
        result = subprocess.run(
            [sys.executable, "-m", "huohuo.market.baostock_minute"],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            timeout=DEADLINE + 2,
        )
        if not result.returncode and len(result.stdout) <= 2_000_000:
            try:
                rows = json.loads(result.stdout)
            except ValueError:
                rows = None
            if isinstance(rows, list) and len(rows) <= MAX_ROWS:
                return rows
        if attempt == 0:
            time.sleep(1.2)
    raise ValueError("Baostock isolated minute query unavailable")


def worker():
    request = json.loads(sys.stdin.read(5000))
    if (
        not isinstance(request, dict)
        or set(request) != {"code", "start", "end", "timeframe", "adjustment"}
    ):
        raise ValueError("invalid Baostock minute request")
    code = request["code"]
    start = date.fromisoformat(request["start"])
    end = date.fromisoformat(request["end"])
    timeframe = request["timeframe"]
    adjustment = request["adjustment"]
    if timeframe not in SUPPORTED or adjustment not in ADJUSTMENTS:
        raise ValueError("invalid Baostock minute options")
    if start > end or (end - start).days > 1095:
        raise ValueError("invalid Baostock minute window")
    security_code(code)
    watchdog = threading.Timer(DEADLINE, lambda: os._exit(124))
    watchdog.daemon = True
    watchdog.start()
    try:
        import baostock as sdk
        import baostock.common.context as context
        import baostock.common.contants as constants

        if (constants.BAOSTOCK_SERVER_IP, constants.BAOSTOCK_SERVER_PORT) != (HOST, PORT):
            raise ValueError("unexpected Baostock endpoint")
        context.apiKey = "0"
        socket.setdefaulttimeout(8)
        with contextlib.redirect_stdout(io.StringIO()):
            rows = read_sdk(sdk, code, start, end, timeframe, adjustment=adjustment)
        print(json.dumps(rows, allow_nan=False))
    finally:
        watchdog.cancel()


if __name__ == "__main__":
    worker()
