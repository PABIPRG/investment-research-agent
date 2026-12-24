# -*- coding: utf-8 -*-
"""Phase 1 数据平面 B3 零网络单测：Tushare Pro BYOK 适配器。

全部通过注入假 transport 或 patch ``_open_endpoint`` 拦截，
绝不访问任何外部网址；凭据泄漏断言覆盖异常消息、source_endpoint、
raw_meta、check_health 与健康表全链路。
"""

import json
import socket
import tempfile
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest.mock import patch

from huohuo.data_plane import (
    ContractMismatchError,
    DataRequest,
    ProviderUnavailableError,
    TushareProProvider,
    build_builtin_providers,
    create_data_plane,
)
from huohuo.data_plane.providers.tushare_pro import to_ts_code
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore

TOKEN = "tok-SECRET-abcdef123456"
CONFIG = {"token": TOKEN}

DAILY_FIELDS = ["ts_code", "trade_date", "open", "high", "low", "close", "vol", "amount"]


def daily_row(ts_code, day, *, open=10.0, high=11.0, low=9.0, close=10.0, vol=100.0, amount=1000.0):
    return [ts_code, day, open, high, low, close, vol, amount]


def factor_row(ts_code, day, factor):
    return [ts_code, day, factor]


def success(fields, items, *, msg=""):
    return {"code": 0, "msg": msg, "data": {"fields": list(fields), "items": [list(row) for row in items]}}


class FakeTransport:
    """假传输：记录调用并按 handler 分发响应；handler 返回 Exception 实例则抛出。"""

    def __init__(self, handler):
        self.handler = handler
        self.calls: list[tuple[str, dict, float]] = []

    def __call__(self, endpoint, payload, timeout):
        self.calls.append((endpoint, payload, timeout))
        result = self.handler(payload)
        if isinstance(result, Exception):
            raise result
        return result


class FakeHttpResponse:
    """假 urlopen 响应：支持上下文管理与按大小截断读取。"""

    def __init__(self, payload: bytes):
        self._payload = payload
        self.read_sizes: list[int] = []

    def read(self, size: int = -1) -> bytes:
        self.read_sizes.append(size)
        return self._payload[:size]

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False


class StepClock:
    """按序吐出预设值的假时钟；耗尽后重复最后一个值。"""

    def __init__(self, *values):
        self._values = list(values)
        self._index = 0

    def __call__(self) -> float:
        value = self._values[self._index] if self._index < len(self._values) else self._values[-1]
        self._index += 1
        return value


# ────────────────────────────────────────────────────────────────────
# to_ts_code 代码规范化
# ────────────────────────────────────────────────────────────────────


class ToTsCodeTests(unittest.TestCase):
    def test_a_share_sh_prefixes(self):
        for code in ("600519", "601398", "603288", "605008", "688111", "689009"):
            self.assertEqual(to_ts_code(code, "a_share"), f"{code}.SH")

    def test_a_share_sz_prefixes(self):
        for code in ("000001", "001979", "002415", "003816", "300750", "301029"):
            self.assertEqual(to_ts_code(code, "a_share"), f"{code}.SZ")

    def test_etf_prefixes(self):
        for code in ("501000", "510300", "512880", "563363", "588000"):
            self.assertEqual(to_ts_code(code, "etf"), f"{code}.SH")
        for code in ("159915", "161725"):
            self.assertEqual(to_ts_code(code, "etf"), f"{code}.SZ")

    def test_index_prefixes(self):
        self.assertEqual(to_ts_code("000300", "index"), "000300.SH")
        self.assertEqual(to_ts_code("000001", "index"), "000001.SH")
        self.assertEqual(to_ts_code("399001", "index"), "399001.SZ")
        self.assertEqual(to_ts_code("399006", "index"), "399006.SZ")

    def test_suffix_case_normalized(self):
        self.assertEqual(to_ts_code("600519.sh", "a_share"), "600519.SH")
        self.assertEqual(to_ts_code("000001.sz", "a_share"), "000001.SZ")
        self.assertEqual(to_ts_code("159915.SZ", "etf"), "159915.SZ")
        self.assertEqual(to_ts_code("510300.Sh", "etf"), "510300.SH")

    def test_whitespace_stripped(self):
        self.assertEqual(to_ts_code(" 600519 ", "a_share"), "600519.SH")

    def test_rejects_bad_suffix(self):
        for symbol in ("600519.BJ", "000001.BJ", "600519.HK", "00700.HK", "AAPL.US", "600519.", "600519.SH.X"):
            with self.assertRaises(ContractMismatchError) as ctx:
                to_ts_code(symbol, "a_share")
            self.assertEqual(ctx.exception.provider_id, "tushare_pro")

    def test_rejects_non_six_digits(self):
        for symbol in ("60051", "6005199", "60a519", "abcdef", ""):
            with self.assertRaises(ContractMismatchError):
                to_ts_code(symbol, "a_share")

    def test_rejects_non_string_and_empty(self):
        for symbol in (None, 600519, "   "):
            with self.assertRaises(ContractMismatchError):
                to_ts_code(symbol, "a_share")

    def test_rejects_exchange_mismatch(self):
        with self.assertRaises(ContractMismatchError):
            to_ts_code("600519.SZ", "a_share")
        with self.assertRaises(ContractMismatchError):
            to_ts_code("000001.SH", "a_share")
        with self.assertRaises(ContractMismatchError):
            to_ts_code("159915.SH", "etf")

    def test_rejects_unknown_prefix_and_asset_class(self):
        with self.assertRaises(ContractMismatchError):
            to_ts_code("900901", "a_share")
        with self.assertRaises(ContractMismatchError):
            to_ts_code("600519", "index")
        with self.assertRaises(ContractMismatchError):
            to_ts_code("159915", "index")
        with self.assertRaises(ContractMismatchError):
            to_ts_code("600519", "fx")


# ────────────────────────────────────────────────────────────────────
# 端点校验与标准库传输
# ────────────────────────────────────────────────────────────────────


class EndpointValidationTests(unittest.TestCase):
    def setUp(self):
        self.provider = TushareProProvider(transport=lambda endpoint, payload, timeout: success([], []))

    def test_valid_endpoints(self):
        for endpoint in (
            "https://api.tushare.pro",
            "http://127.0.0.1:8080/gateway",
            "https://api.example.com/pro/v1",
        ):
            self.assertEqual(self.provider._validate_endpoint(endpoint), endpoint)

    def test_rejects_invalid_endpoints(self):
        cases = [
            None,
            123,
            "",
            "ftp://api.tushare.pro",
            "api.tushare.pro",
            "https://",
            "https://user:pass@api.tushare.pro",
            "https://user@api.tushare.pro",
            "https://api.tushare.pro\r\nX-Injected: 1",
            "https://api.tushare.pro\n",
            "not a url",
        ]
        for endpoint in cases:
            with self.assertRaises(ProviderUnavailableError) as ctx:
                self.provider._validate_endpoint(endpoint)
            self.assertEqual(ctx.exception.code, "TUSHARE_INVALID_ENDPOINT")
            self.assertFalse(ctx.exception.retryable)
            self.assertEqual(ctx.exception.provider_id, "tushare_pro")


class DefaultTransportTests(unittest.TestCase):
    def test_post_body_contains_token_url_does_not(self):
        provider = TushareProProvider()
        captured = {}

        def fake_urlopen(request, timeout=None):
            captured["request"] = request
            captured["timeout"] = timeout
            return FakeHttpResponse(json.dumps({"code": 0, "msg": "", "data": None}).encode("utf-8"))

        payload = {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""}
        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            result = provider._default_transport("https://api.tushare.pro", payload, 15.0)
        self.assertEqual(result, {"code": 0, "msg": "", "data": None})
        request = captured["request"]
        self.assertEqual(request.full_url, "https://api.tushare.pro")
        self.assertNotIn(TOKEN, request.full_url)
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.headers.get("Content-type"), "application/json")
        self.assertEqual(json.loads(request.data.decode("utf-8")), payload)
        self.assertEqual(captured["timeout"], 15.0)

    def test_url_error_redacted(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            raise urllib.error.URLError(f"connection refused for {TOKEN}")

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_TRANSPORT_FAILED")
        self.assertTrue(ctx.exception.retryable)
        self.assertNotIn(TOKEN, str(ctx.exception))
        self.assertIn("***", str(ctx.exception))

    def test_http_error_redacted(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            raise urllib.error.HTTPError(
                "https://api.tushare.pro", 401, f"unauthorized {TOKEN}", None, None
            )

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_TRANSPORT_FAILED")
        self.assertNotIn(TOKEN, str(ctx.exception))

    def test_timeout_redacted(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            raise socket.timeout(f"timed out with {TOKEN}")

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_TRANSPORT_FAILED")
        self.assertNotIn(TOKEN, str(ctx.exception))

    def test_response_too_large(self):
        provider = TushareProProvider(max_response_bytes=64)
        holder = {}

        def fake_urlopen(request, timeout=None):
            response = FakeHttpResponse(b"x" * 200)
            holder["response"] = response
            return response

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_RESPONSE_TOO_LARGE")
        self.assertFalse(ctx.exception.retryable)
        # 只读取 max_response_bytes + 1 字节用于判定超限。
        self.assertEqual(holder["response"].read_sizes, [65])

    def test_invalid_json(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            return FakeHttpResponse(b"not-json")

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_BAD_RESPONSE")

    def test_non_dict_json(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            return FakeHttpResponse(b"[1, 2]")

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_BAD_RESPONSE")

    def test_invalid_utf8(self):
        provider = TushareProProvider()

        def fake_urlopen(request, timeout=None):
            return FakeHttpResponse(b"\xff\xfe")

        with patch("huohuo.data_plane.providers.tushare_pro._open_endpoint", fake_urlopen):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._default_transport(
                    "https://api.tushare.pro",
                    {"api_name": "trade_cal", "token": TOKEN, "params": {}, "fields": ""},
                    5.0,
                )
        self.assertEqual(ctx.exception.code, "TUSHARE_BAD_RESPONSE")


# ────────────────────────────────────────────────────────────────────
# _call_api 解包与错误码映射
# ────────────────────────────────────────────────────────────────────


class CallApiTests(unittest.TestCase):
    def test_not_configured_zero_network(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        for config in ({}, {"token": ""}, {"token": "   "}, None):
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._call_api("trade_cal", {}, config)
            self.assertEqual(ctx.exception.code, "TUSHARE_NOT_CONFIGURED")
            self.assertFalse(ctx.exception.retryable)
            self.assertEqual(ctx.exception.provider_id, "tushare_pro")
        self.assertEqual(transport.calls, [])

    def test_payload_and_default_endpoint(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport, timeout=7.5)
        provider._call_api("trade_cal", {"exchange": "SSE"}, CONFIG)
        endpoint, payload, timeout = transport.calls[0]
        self.assertEqual(endpoint, "https://api.tushare.pro")
        self.assertNotIn(TOKEN, endpoint)
        self.assertEqual(set(payload), {"api_name", "token", "params", "fields"})
        self.assertEqual(payload["api_name"], "trade_cal")
        self.assertEqual(payload["token"], TOKEN)
        self.assertEqual(payload["params"], {"exchange": "SSE"})
        self.assertEqual(payload["fields"], "")
        self.assertEqual(timeout, 7.5)

    def test_custom_endpoint_used(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        provider._call_api("trade_cal", {}, {"token": TOKEN, "endpoint": "http://127.0.0.1:9/api"})
        self.assertEqual(transport.calls[0][0], "http://127.0.0.1:9/api")

    def test_invalid_endpoint_rejected_before_transport(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        with self.assertRaises(ProviderUnavailableError) as ctx:
            provider._call_api("trade_cal", {}, {"token": TOKEN, "endpoint": "ftp://api.example"})
        self.assertEqual(ctx.exception.code, "TUSHARE_INVALID_ENDPOINT")
        self.assertEqual(transport.calls, [])

    def test_error_code_mapping(self):
        cases = [
            ({"code": 40101, "msg": "token not found"}, "TUSHARE_AUTH_FAILED", False),
            ({"code": 1, "msg": "please check your token"}, "TUSHARE_AUTH_FAILED", False),
            ({"code": 2, "msg": "Token Invalid"}, "TUSHARE_AUTH_FAILED", False),
            ({"code": 2, "msg": "认证失败"}, "TUSHARE_AUTH_FAILED", False),
            ({"code": 2, "msg": "Invalid Token provided"}, "TUSHARE_AUTH_FAILED", False),
            ({"code": 2, "msg": "积分不足"}, "TUSHARE_PERMISSION_DENIED", False),
            ({"code": 2, "msg": "没有访问权限"}, "TUSHARE_PERMISSION_DENIED", False),
            ({"code": 2, "msg": "permission denied"}, "TUSHARE_PERMISSION_DENIED", False),
            ({"code": 40203, "msg": ""}, "TUSHARE_RATE_LIMITED", True),
            ({"code": 2, "msg": "每分钟访问超限"}, "TUSHARE_RATE_LIMITED", True),
            ({"code": 2, "msg": "频率控制触发"}, "TUSHARE_RATE_LIMITED", True),
            ({"code": 2, "msg": "rate limit exceeded"}, "TUSHARE_RATE_LIMITED", True),
            ({"code": 9, "msg": "something else"}, "TUSHARE_API_ERROR", True),
        ]
        for response, expected_code, expected_retryable in cases:
            transport = FakeTransport(lambda payload, resp=response: resp)
            provider = TushareProProvider(transport=transport)
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._call_api("trade_cal", {}, CONFIG)
            self.assertEqual(ctx.exception.code, expected_code, msg=str(response))
            self.assertEqual(ctx.exception.retryable, expected_retryable)
            self.assertEqual(ctx.exception.provider_id, "tushare_pro")

    def test_error_message_redacted(self):
        transport = FakeTransport(
            lambda payload: {"code": 9, "msg": f"boom {TOKEN}", "data": None}
        )
        provider = TushareProProvider(transport=transport)
        with self.assertRaises(ProviderUnavailableError) as ctx:
            provider._call_api("trade_cal", {}, CONFIG)
        self.assertEqual(ctx.exception.code, "TUSHARE_API_ERROR")
        self.assertNotIn(TOKEN, str(ctx.exception))
        self.assertIn("***", str(ctx.exception))

    def test_success_unwrapping(self):
        transport = FakeTransport(
            lambda payload: {
                "code": 0,
                "msg": "",
                "data": {
                    "fields": ["ts_code", "trade_date", "close"],
                    "items": [["600519.SH", "20250102", 10.5], ("600519.SH", "20250103", 11.0)],
                },
            }
        )
        provider = TushareProProvider(transport=transport)
        rows = provider._call_api("daily", {}, CONFIG)
        self.assertEqual(
            rows,
            [
                {"ts_code": "600519.SH", "trade_date": "20250102", "close": 10.5},
                {"ts_code": "600519.SH", "trade_date": "20250103", "close": 11.0},
            ],
        )

    def test_empty_data_variants(self):
        for data in (None, {}, {"fields": [], "items": []}):
            transport = FakeTransport(lambda payload, d=data: {"code": 0, "msg": "", "data": d})
            provider = TushareProProvider(transport=transport)
            self.assertEqual(provider._call_api("daily", {}, CONFIG), [])

    def test_bad_response_structures(self):
        cases = [
            ["not", "a", "dict"],
            {"code": 0, "msg": "", "data": ["oops"]},
            {"code": 0, "msg": "", "data": {"fields": "oops", "items": []}},
            {"code": 0, "msg": "", "data": {"fields": ["a", ""], "items": [["x"]]}},
            {"code": 0, "msg": "", "data": {"fields": ["a"], "items": "oops"}},
            {"code": 0, "msg": "", "data": {"fields": ["a"], "items": [{"a": 1}]}},
            {"code": 0, "msg": "", "data": {"fields": [], "items": [["x"]]}},
        ]
        for response in cases:
            transport = FakeTransport(lambda payload, resp=response: resp)
            provider = TushareProProvider(transport=transport)
            with self.assertRaises(ProviderUnavailableError) as ctx:
                provider._call_api("daily", {}, CONFIG)
            self.assertEqual(ctx.exception.code, "TUSHARE_BAD_RESPONSE", msg=str(response))


# ────────────────────────────────────────────────────────────────────
# daily_ohlcv：升序归一、单位换算、复权与 Fail-Closed
# ────────────────────────────────────────────────────────────────────


class DailyOhlcvTests(unittest.TestCase):
    def provider_with(self, handler):
        transport = FakeTransport(handler)
        return TushareProProvider(transport=transport), transport

    def daily_handler(self, rows, factor_rows=None):
        def handler(payload):
            api = payload["api_name"]
            if api in ("daily", "fund_daily"):
                return success(DAILY_FIELDS, rows)
            if api in ("adj_factor", "fund_adj"):
                return success(["ts_code", "trade_date", "adj_factor"], factor_rows or [])
            return success([], [])

        return handler

    def test_a_share_descending_rows_become_ascending(self):
        # Tushare 默认按日期降序返回；适配器必须归一为升序。
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20250103", open=20.0, high=22.0, low=19.0, close=21.0, vol=200.5, amount=1234.5),
                daily_row("600519.SH", "20250102", open=10.0, high=11.0, low=9.0, close=10.0, vol=1234.5, amount=5678.9),
            ]
        )
        provider, transport = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            start_date="2025-01-01",
            end_date="2025-01-31",
            adjustment="none",
        )
        response = provider.fetch(request, CONFIG)
        self.assertEqual([row["date"] for row in response.records], ["2025-01-02", "2025-01-03"])
        first, second = response.records
        # vol（手）×100 → 股；amount（千元）×1000 → 元。
        self.assertEqual(first["volume"], 123450.0)
        self.assertEqual(first["amount"], 5678900.0)
        self.assertEqual(second["volume"], 20050.0)
        self.assertEqual(second["amount"], 1234500.0)
        endpoint, payload, timeout = transport.calls[0]
        self.assertEqual(
            payload["params"],
            {"ts_code": "600519.SH", "start_date": "20250101", "end_date": "20250131"},
        )

    def test_unit_conversion_rounding(self):
        handler = self.daily_handler(
            [daily_row("600519.SH", "20250102", vol=12.3456, amount=0.12345)]
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(capability="daily_ohlcv", symbol="600519", adjustment="none")
        response = provider.fetch(request, CONFIG)
        record = response.records[0]
        self.assertEqual(record["volume"], 1234.56)
        self.assertEqual(record["amount"], 123.45)

    def test_metadata_and_volume_evidence(self):
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20250102"),
                daily_row("600519.SH", "20250103"),
            ]
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="none",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        self.assertTrue(response.volume_verified)
        self.assertEqual(response.volume_unit, "shares")
        self.assertEqual(
            response.volume_unit_evidence,
            "tushare_pro:daily vol(手)*100 -> shares; amount(千元)*1000 -> CNY",
        )
        self.assertEqual(response.source_endpoint, "tushare_pro:daily")
        self.assertEqual(response.tier, "L2")
        self.assertEqual(
            response.raw_meta,
            {"api_name": "daily", "ts_code": "600519.SH", "adjustment": "none", "bars": 2},
        )
        # 全链路零凭据泄漏。
        self.assertNotIn(TOKEN, json.dumps(response.raw_meta, ensure_ascii=False))
        self.assertNotIn(TOKEN, response.source_endpoint)
        self.assertNotIn(TOKEN, json.dumps(response.warnings, ensure_ascii=False))

    def test_window_filter_and_bad_rows_skipped(self):
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20241231"),  # 早于窗口
                daily_row("600519.SH", "20250102"),  # 有效
                daily_row("600519.SH", "20250103", close=None),  # 缺收盘价
                daily_row("600519.SH", "20250106", close=0),  # 非正数
                ["600519.SH", None, 10.0, 11.0, 9.0, 10.0, 100.0, 1000.0],  # 缺日期
                daily_row("600519.SH", "20250205"),  # 晚于窗口
            ]
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="none",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        self.assertEqual([row["date"] for row in response.records], ["2025-01-02"])

    def test_etf_uses_fund_daily_and_fund_adj(self):
        handler = self.daily_handler(
            [daily_row("159915.SZ", "20250102"), daily_row("159915.SZ", "20250103")],
            factor_rows=[factor_row("159915.SZ", "20250102", 1.0), factor_row("159915.SZ", "20250103", 1.0)],
        )
        provider, transport = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="159915",
            asset_class="etf",
            adjustment="hfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        self.assertEqual([call[1]["api_name"] for call in transport.calls], ["fund_daily", "fund_adj"])
        self.assertTrue(all(call[1]["params"]["ts_code"] == "159915.SZ" for call in transport.calls))
        self.assertEqual(response.source_endpoint, "tushare_pro:fund_daily")
        self.assertEqual(
            response.volume_unit_evidence,
            "tushare_pro:fund_daily vol(手)*100 -> shares; amount(千元)*1000 -> CNY",
        )

    def test_hfq_exact_values(self):
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20250102", open=10.0, high=11.0, low=9.0, close=10.0, vol=100.0),
                daily_row("600519.SH", "20250103", open=20.0, high=22.0, low=19.0, close=21.0, vol=200.0),
            ],
            factor_rows=[
                factor_row("600519.SH", "20250102", 1.2),
                factor_row("600519.SH", "20250103", 1.5),
            ],
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="hfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        first, second = response.records
        # 手算：价格 × 当天因子，round 4；成交量不受复权影响。
        self.assertEqual((first["open"], first["high"], first["low"], first["close"]), (12.0, 13.2, 10.8, 12.0))
        self.assertEqual((second["open"], second["high"], second["low"], second["close"]), (30.0, 33.0, 28.5, 31.5))
        self.assertEqual(first["volume"], 10000.0)
        self.assertEqual(second["volume"], 20000.0)
        for record in response.records:
            self.assertGreaterEqual(record["high"], max(record["open"], record["close"]))
            self.assertLessEqual(record["low"], min(record["open"], record["close"]))

    def test_qfq_exact_values(self):
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20250102", open=10.0, high=11.0, low=9.0, close=10.0),
                daily_row("600519.SH", "20250103", open=20.0, high=22.0, low=19.0, close=21.0),
            ],
            factor_rows=[
                factor_row("600519.SH", "20250102", 1.2),
                factor_row("600519.SH", "20250103", 1.5),
            ],
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="qfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        first, second = response.records
        # 手算：最新交易日因子 1.5 为锚；1.2/1.5 = 0.8。
        self.assertEqual((first["open"], first["high"], first["low"], first["close"]), (8.0, 8.8, 7.2, 8.0))
        self.assertEqual((second["open"], second["high"], second["low"], second["close"]), (20.0, 22.0, 19.0, 21.0))

    def test_ohlc_invariant_fixed_after_rounding(self):
        # 原始行 high < close（坏数据）；复权修正后必须恢复 OHLC 不变量。
        handler = self.daily_handler(
            [daily_row("600519.SH", "20250102", open=10.0, high=9.0, low=9.5, close=10.0)],
            factor_rows=[factor_row("600519.SH", "20250102", 1.0)],
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="hfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        record = response.records[0]
        self.assertGreaterEqual(record["high"], max(record["open"], record["close"]))
        self.assertLessEqual(record["low"], min(record["open"], record["close"]))

    def test_missing_factor_fail_closed(self):
        handler = self.daily_handler(
            [
                daily_row("600519.SH", "20250102"),
                daily_row("600519.SH", "20250103"),
            ],
            factor_rows=[factor_row("600519.SH", "20250102", 1.2)],  # 缺 01-03
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="qfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        with self.assertRaises(ProviderUnavailableError) as ctx:
            provider.fetch(request, CONFIG)
        self.assertEqual(ctx.exception.code, "ADJ_FACTOR_MISSING")
        self.assertEqual(ctx.exception.provider_id, "tushare_pro")

    def test_nonpositive_factor_fail_closed(self):
        handler = self.daily_handler(
            [daily_row("600519.SH", "20250102")],
            factor_rows=[factor_row("600519.SH", "20250102", 0.0)],
        )
        provider, _ = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="hfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        with self.assertRaises(ProviderUnavailableError) as ctx:
            provider.fetch(request, CONFIG)
        self.assertEqual(ctx.exception.code, "ADJ_FACTOR_MISSING")

    def test_adjustment_none_does_not_call_factor_api(self):
        handler = self.daily_handler([daily_row("600519.SH", "20250102")])
        provider, transport = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="none",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        provider.fetch(request, CONFIG)
        self.assertEqual(len(transport.calls), 1)

    def test_empty_daily_rows_skip_factor_api(self):
        handler = self.daily_handler([], factor_rows=[factor_row("600519.SH", "20250102", 1.2)])
        provider, transport = self.provider_with(handler)
        request = DataRequest(
            capability="daily_ohlcv",
            symbol="600519",
            asset_class="a_share",
            adjustment="hfq",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        self.assertEqual(response.records, [])
        self.assertEqual(len(transport.calls), 1)

    def test_rejected_before_network(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        cases = [
            DataRequest(capability="daily_ohlcv", symbol="600519", asset_class="index"),
            DataRequest(capability="daily_ohlcv", symbol="600519", asset_class="etf", adjustment="wheel"),
            DataRequest(capability="daily_ohlcv", symbol="", asset_class="a_share"),
            DataRequest(capability="daily_ohlcv", symbol="600519", asset_class="etf"),  # 600 前缀非 ETF
        ]
        for request in cases:
            with self.assertRaises(ContractMismatchError):
                provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])


# ────────────────────────────────────────────────────────────────────
# index_daily / financial_summary / announcements / trading_calendar
# ────────────────────────────────────────────────────────────────────


class IndexDailyTests(unittest.TestCase):
    def test_index_daily_success(self):
        def handler(payload):
            return success(
                DAILY_FIELDS,
                [
                    daily_row("000300.SH", "20250103", open=40.0, high=41.0, low=39.0, close=40.5, vol=300.0, amount=3000.0),
                    daily_row("000300.SH", "20250102", open=38.0, high=39.0, low=37.0, close=38.5, vol=250.0, amount=2500.0),
                ],
            )

        transport = FakeTransport(handler)
        provider = TushareProProvider(transport=transport)
        request = DataRequest(
            capability="index_daily",
            symbol="000300",
            asset_class="index",
            adjustment="none",
            start_date="2025-01-01",
            end_date="2025-01-31",
        )
        response = provider.fetch(request, CONFIG)
        self.assertEqual([row["date"] for row in response.records], ["2025-01-02", "2025-01-03"])
        self.assertEqual(response.records[0]["volume"], 25000.0)
        self.assertEqual(response.records[0]["amount"], 2500000.0)
        self.assertTrue(response.volume_verified)
        self.assertEqual(response.volume_unit, "shares")
        self.assertEqual(
            response.volume_unit_evidence,
            "tushare_pro:index_daily vol(手)*100 -> shares; amount(千元)*1000 -> CNY",
        )
        self.assertEqual(response.source_endpoint, "tushare_pro:index_daily")
        endpoint, payload, _timeout = transport.calls[0]
        self.assertEqual(payload["api_name"], "index_daily")
        self.assertEqual(payload["params"], {"ts_code": "000300.SH", "start_date": "20250101", "end_date": "20250131"})

    def test_qfq_rejected(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        request = DataRequest(
            capability="index_daily", symbol="000300", asset_class="index", adjustment="qfq"
        )
        with self.assertRaises(ContractMismatchError):
            provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])

    def test_wrong_asset_class_rejected(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        request = DataRequest(capability="index_daily", symbol="600519", asset_class="a_share")
        with self.assertRaises(ContractMismatchError):
            provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])


class OtherCapabilityTests(unittest.TestCase):
    def test_financial_summary(self):
        def handler(payload):
            return success(
                ["ts_code", "ann_date", "roe"],
                [["600519.SH", "20241231", 30.5]],
            )

        transport = FakeTransport(handler)
        provider = TushareProProvider(transport=transport)
        request = DataRequest(
            capability="financial_summary",
            symbol="600519",
            asset_class="a_share",
            params={"start_date": "2024-01-01", "end_date": "2024-12-31", "period": "20241231"},
        )
        response = provider.fetch(request, CONFIG)
        _, payload, _timeout = transport.calls[0]
        self.assertEqual(payload["api_name"], "fina_indicator")
        self.assertEqual(
            payload["params"],
            {"ts_code": "600519.SH", "start_date": "20240101", "end_date": "20241231", "period": "20241231"},
        )
        self.assertEqual(response.records, [{"ts_code": "600519.SH", "ann_date": "20241231", "roe": 30.5}])
        self.assertEqual(response.source_endpoint, "tushare_pro:fina_indicator")
        self.assertEqual(response.raw_meta, {"api_name": "fina_indicator", "ts_code": "600519.SH"})

    def test_financial_summary_without_optional_params(self):
        transport = FakeTransport(lambda payload: success(["ts_code"], [["600519.SH"]]))
        provider = TushareProProvider(transport=transport)
        request = DataRequest(capability="financial_summary", symbol="600519", asset_class="a_share")
        provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls[0][1]["params"], {"ts_code": "600519.SH"})

    def test_financial_summary_rejects_non_a_share(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        request = DataRequest(capability="financial_summary", symbol="159915", asset_class="etf")
        with self.assertRaises(ContractMismatchError):
            provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])

    def test_announcements_normalizes_ann_date(self):
        def handler(payload):
            return success(
                ["ts_code", "ann_date", "title"],
                [
                    ["600519.SH", "20250103", "年度报告"],
                    ["600519.SH", "2025-01-02", "提示性公告"],
                ],
            )

        transport = FakeTransport(handler)
        provider = TushareProProvider(transport=transport)
        request = DataRequest(
            capability="announcements",
            symbol="600519",
            asset_class="a_share",
            params={"start_date": "2025-01-01", "end_date": "2025-01-31"},
        )
        response = provider.fetch(request, CONFIG)
        _, payload, _timeout = transport.calls[0]
        self.assertEqual(payload["api_name"], "anns_d")
        self.assertEqual(
            payload["params"], {"ts_code": "600519.SH", "start_date": "20250101", "end_date": "20250131"}
        )
        self.assertEqual(response.records[0]["ann_date"], "2025-01-03")
        self.assertEqual(response.records[1]["ann_date"], "2025-01-02")
        self.assertEqual(response.source_endpoint, "tushare_pro:anns_d")

    def test_announcements_rejects_non_a_share(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        request = DataRequest(capability="announcements", symbol="159915", asset_class="etf")
        with self.assertRaises(ContractMismatchError):
            provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])

    def test_empty_complete_and_interrupted_disclosure_windows(self):
        request=DataRequest(capability='announcements',symbol='600519',asset_class='a_share',
                            end_date='2026-12-19',params={'days':730})
        payload=success(['ts_code','ann_date','title'],[])
        transport=FakeTransport(lambda _payload:payload)
        provider=TushareProProvider(transport=transport)
        result=provider.fetch(request,CONFIG)
        self.assertEqual(transport.calls[0][1]['params']['start_date'],'20241219')
        self.assertTrue(result.raw_meta['complete'])
        self.assertEqual(result.records,[])
        payload['data']['items']=[['600519.SH','20261101','公告']]
        payload['data']['has_more']=False
        self.assertTrue(provider.fetch(request,CONFIG).raw_meta['complete'])
        payload['data']['has_more']=True
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(request,CONFIG)
        payload['data']=None
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(request,CONFIG)

    def test_trading_calendar_filters_and_sorts(self):
        def handler(payload):
            return success(
                ["exchange", "cal_date", "is_open", "pretrade_date"],
                [
                    ["SSE", "20250103", 1, "20250102"],
                    ["SSE", "20250102", "1", "20250101"],
                    ["SSE", "20250101", 0, "20241231"],  # 元旦休市
                    ["SSE", "20241231", "0", "20241230"],
                    ["SSE", "20241230", True, "20241227"],
                ],
            )

        transport = FakeTransport(handler)
        provider = TushareProProvider(transport=transport)
        request = DataRequest(
            capability="trading_calendar",
            start_date="2024-12-30",
            end_date="2025-01-03",
        )
        response = provider.fetch(request, CONFIG)
        _, payload, _timeout = transport.calls[0]
        self.assertEqual(payload["api_name"], "trade_cal")
        self.assertEqual(
            payload["params"],
            {"exchange": "SSE", "is_open": "1", "start_date": "20241230", "end_date": "20250103"},
        )
        self.assertEqual(
            response.records,
            [
                {"trade_date": "2024-12-30", "exchange": "SSE"},
                {"trade_date": "2025-01-02", "exchange": "SSE"},
                {"trade_date": "2025-01-03", "exchange": "SSE"},
            ],
        )
        self.assertEqual(response.source_endpoint, "tushare_pro:trade_cal")

    def test_financial_and_announcements_use_request_window(self):
        transport = FakeTransport(lambda payload: success(["ts_code", "ann_date"], [["600519.SH", "20260501"]]))
        provider = TushareProProvider(transport=transport)
        provider.fetch(
            DataRequest(
                capability="financial_summary",
                symbol="600519",
                asset_class="a_share",
                start_date="2026-01-01",
                end_date="2026-10-01",
            ),
            CONFIG,
        )
        self.assertEqual(
            transport.calls[0][1]["params"],
            {"ts_code": "600519.SH", "start_date": "20260101", "end_date": "20261001"},
        )
        # request.params 可显式覆盖外层窗口日期。
        provider.fetch(
            DataRequest(
                capability="announcements",
                symbol="600519",
                asset_class="a_share",
                start_date="2026-01-01",
                end_date="2026-10-01",
                params={"start_date": "2026-06-01"},
            ),
            CONFIG,
        )
        self.assertEqual(
            transport.calls[1][1]["params"],
            {"ts_code": "600519.SH", "start_date": "20260601", "end_date": "20261001"},
        )

    def test_unsupported_capability_rejected(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        for capability in ("quote_snapshot", "company_profile", "news"):
            request = DataRequest(capability=capability, symbol="600519", asset_class="a_share")
            with self.assertRaises(ContractMismatchError):
                provider.fetch(request, CONFIG)
        self.assertEqual(transport.calls, [])


# ────────────────────────────────────────────────────────────────────
# check_health 连接测试探针
# ────────────────────────────────────────────────────────────────────


class CheckHealthTests(unittest.TestCase):
    def test_unconfigured_never_calls_transport(self):
        transport = FakeTransport(lambda payload: success([], []))
        provider = TushareProProvider(transport=transport)
        result = provider.check_health({})
        self.assertEqual(
            result,
            {
                "status": "unconfigured",
                "provider_id": "tushare_pro",
                "error_code": "TUSHARE_NOT_CONFIGURED",
                "message": "尚未配置 API Token",
            },
        )
        self.assertEqual(transport.calls, [])
        result = provider.check_health({"token": "   "})
        self.assertEqual(result["status"], "unconfigured")
        self.assertEqual(transport.calls, [])

    def test_healthy_with_latency(self):
        transport = FakeTransport(
            lambda payload: success(
                ["exchange", "cal_date", "is_open"], [["SSE", "20250102", 1]]
            )
        )
        provider = TushareProProvider(transport=transport, clock=StepClock(100.0, 100.25))
        result = provider.check_health(CONFIG)
        self.assertEqual(result["status"], "healthy")
        self.assertEqual(result["provider_id"], "tushare_pro")
        self.assertEqual(result["latency_ms"], 250.0)
        self.assertEqual(result["message"], "Tushare Pro 连接与凭据验证通过")
        endpoint, payload, _timeout = transport.calls[0]
        self.assertEqual(payload["api_name"], "trade_cal")
        self.assertEqual(
            payload["params"],
            {"exchange": "SSE", "start_date": "20250102", "end_date": "20250102", "is_open": "1"},
        )
        self.assertEqual(payload["token"], TOKEN)
        self.assertNotIn(TOKEN, endpoint)
        self.assertNotIn(TOKEN, json.dumps(result, ensure_ascii=False))

    def test_unhealthy_redacted(self):
        transport = FakeTransport(
            lambda payload: ProviderUnavailableError(
                f"auth failed with {TOKEN}",
                code="TUSHARE_AUTH_FAILED",
                provider_id="tushare_pro",
                retryable=False,
            )
        )
        provider = TushareProProvider(transport=transport, clock=StepClock(100.0, 101.0))
        result = provider.check_health(CONFIG)
        self.assertEqual(result["status"], "unhealthy")
        self.assertEqual(result["error_code"], "TUSHARE_AUTH_FAILED")
        self.assertNotIn(TOKEN, result["message"])
        self.assertIn("***", result["message"])
        self.assertNotIn(TOKEN, json.dumps(result, ensure_ascii=False))

    def test_unhealthy_generic_exception(self):
        transport = FakeTransport(lambda payload: RuntimeError("boom"))
        provider = TushareProProvider(transport=transport, clock=StepClock(100.0))
        result = provider.check_health(CONFIG)
        self.assertEqual(result["status"], "unhealthy")
        self.assertEqual(result["error_code"], "TUSHARE_HEALTH_FAILED")
        self.assertEqual(result["message"], "boom")


# ────────────────────────────────────────────────────────────────────
# 端到端集成：create_data_plane + DailyBarCache + DataGateway
# ────────────────────────────────────────────────────────────────────


class EndToEndTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = SqliteBusinessStore(Path(self.tmp.name) / "business.sqlite3")
        self.addCleanup(self.store.close)
        self.tushare_transport = FakeTransport(self._tushare_handler)
        self.baostock_calls: list[tuple] = []
        self.registry, self.gateway, self.bar_cache = create_data_plane(
            self.store,
            providers=build_builtin_providers(
                baostock_fetcher=self._fake_baostock,
                tushare_transport=self.tushare_transport,
            ),
        )

    def _tushare_handler(self, payload):
        if payload["api_name"] == "daily":
            return success(
                DAILY_FIELDS,
                [
                    daily_row("600519.SH", "20250103", open=20.0, high=22.0, low=19.0, close=21.0, vol=200.0, amount=2000.0),
                    daily_row("600519.SH", "20250102", open=10.0, high=11.0, low=9.0, close=10.0, vol=100.0, amount=1000.0),
                ],
            )
        return success([], [])

    def _fake_baostock(self, code, lookback, *, indices=False, adjustment="2"):
        self.baostock_calls.append((code, lookback, indices, adjustment))
        return [
            {"date": "2025-01-02", "open": 10.0, "high": 11.0, "low": 9.0, "close": 10.0, "volume": 100.0, "amount": 1000.0},
            {"date": "2025-01-03", "open": 20.0, "high": 22.0, "low": 19.0, "close": 21.0, "volume": 200.0, "amount": 2000.0},
        ]

    def request(self, **kwargs):
        return DataRequest(
            capability=kwargs.pop("capability", "daily_ohlcv"),
            symbol=kwargs.pop("symbol", "600519"),
            asset_class=kwargs.pop("asset_class", "a_share"),
            adjustment=kwargs.pop("adjustment", "none"),
            start_date=kwargs.pop("start_date", "2025-01-02"),
            end_date=kwargs.pop("end_date", "2025-01-03"),
            principal="alice",
            **kwargs,
        )

    def enable_tushare(self):
        self.registry.save_config("alice", "tushare_pro", {"token": TOKEN})
        self.registry.update_preferences(
            "alice", [{"provider_id": "tushare_pro", "enabled": True}]
        )

    def test_unconfigured_tushare_not_a_candidate(self):
        response = self.gateway.fetch(self.request())
        self.assertEqual(response.provider_id, "baostock")
        self.assertEqual(self.tushare_transport.calls, [])
        self.assertEqual(len(self.baostock_calls), 1)

    def test_tushare_preferred_after_configuration(self):
        self.enable_tushare()
        view = next(
            item for item in self.registry.list_providers("alice")
            if item["provider_id"] == "tushare_pro"
        )
        self.assertEqual(view["priority"], 15)
        self.assertTrue(view["enabled"])
        self.assertEqual(view["tier"], "L2")
        self.assertNotIn(TOKEN, json.dumps(view, ensure_ascii=False))
        response = self.gateway.fetch(self.request())
        self.assertEqual(response.provider_id, "tushare_pro")
        self.assertEqual(response.source_endpoint, "tushare_pro:daily")
        self.assertEqual(len(self.tushare_transport.calls), 1)
        self.assertEqual(self.baostock_calls, [])

    def test_volume_verified_on_each_execution_without_persisting(self):
        self.enable_tushare()
        request = self.request(requires_volume_verified=True)
        first = self.gateway.fetch(request)
        self.assertFalse(first.cache_hit)
        self.assertTrue(first.volume_verified)
        self.assertEqual(first.volume_unit, "shares")
        rows = self.bar_cache.query_bars("600519", "a_share", "none", "2025-01-02", "2025-01-03")
        self.assertFalse(rows["records"])
        second = self.gateway.fetch(request)
        self.assertFalse(second.cache_hit)
        self.assertTrue(second.volume_verified)
        self.assertEqual(second.volume_unit, "shares")
        self.assertEqual(len(self.tushare_transport.calls), 2)
        self.assertEqual(self.baostock_calls, [])

    def test_rate_limited_falls_back_to_baostock(self):
        self.enable_tushare()
        self.tushare_transport.handler = lambda payload: ProviderUnavailableError(
            f"rate limited, token {TOKEN} rejected",
            code="TUSHARE_RATE_LIMITED",
            provider_id="tushare_pro",
            retryable=True,
        )
        response = self.gateway.fetch(self.request())
        self.assertEqual(response.provider_id, "baostock")
        self.assertEqual(len(self.baostock_calls), 1)
        # 健康表精确记录结构化错误码，且错误消息对 token 完全脱敏。
        health = self.registry._health("alice", "tushare_pro")
        self.assertEqual(health["last_error_code"], "TUSHARE_RATE_LIMITED")
        self.assertNotIn(TOKEN, health["last_error_message"] or "")

    def test_volume_verified_required_never_falls_back_to_unverified(self):
        self.enable_tushare()
        self.tushare_transport.handler = lambda payload: ProviderUnavailableError(
            f"rate limited, token {TOKEN} rejected",
            code="TUSHARE_RATE_LIMITED",
            provider_id="tushare_pro",
            retryable=True,
        )
        with self.assertRaises(ProviderUnavailableError) as ctx:
            self.gateway.fetch(self.request(requires_volume_verified=True))
        # 绝不降级至未核验的 baostock。
        self.assertEqual(self.baostock_calls, [])
        self.assertEqual(ctx.exception.attempted_providers, ["tushare_pro"])
        self.assertNotIn(TOKEN, str(ctx.exception))
        self.assertNotIn(TOKEN, json.dumps(ctx.exception.failure_reasons, ensure_ascii=False))
        health = self.registry._health("alice", "tushare_pro")
        self.assertNotIn(TOKEN, health["last_error_message"] or "")


if __name__ == "__main__":
    unittest.main()
