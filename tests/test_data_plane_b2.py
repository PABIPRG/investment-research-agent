# -*- coding: utf-8 -*-
"""Phase 1 数据平面 B2 零网络单测：日线缓存、进程隔离、白名单 worker、
四个标准适配器、网关缓存集成与一站式装配。全部注入假依赖与假时钟，
子进程测试只启动本地 python，绝不访问任何外部网址。
"""

import contextlib
import os
import tempfile
import time
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pandas as pd

from huohuo.contracts import Invalid
from huohuo.data_plane import (
    AkShareProvider,
    BaoStockProvider,
    CninfoProvider,
    ContractMismatchError,
    DailyBarCache,
    DataGateway,
    DataProviderRegistry,
    DataRequest,
    DataResponse,
    ProviderUnavailableError,
    SinaTencentProvider,
    build_builtin_providers,
    create_data_plane,
    run_isolated_module,
)
from huohuo.data_plane import akshare_worker, isolation
from huohuo.data_plane.providers import common as provider_common
from huohuo.market.calendar import CalendarUnavailable
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore

SECRET = "tok-SECRET-abcdef123456"

# 2026-10 的部分交易日（与 B1 日历测试一致）：10-01 周四 … 10-09 周五。
SESSIONS = [
    "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
    "2026-10-08", "2026-10-09", "2026-10-12", "2026-10-13", "2026-10-14",
]


def make_store(root: Path) -> SqliteBusinessStore:
    return SqliteBusinessStore(root / "business.sqlite3")


def bar(day: str, *, close: float = 10.5, volume: float = 1000.0) -> dict:
    # low/high 随 close 调整，保证 close 偏离默认值时记录仍满足 OHLC 约束。
    return {
        "date": day,
        "open": 10.0,
        "high": max(11.0, close),
        "low": min(9.5, close),
        "close": close,
        "volume": volume,
        "amount": 10000.0,
    }


def bars_between(start: str, end: str, *, close: float = 10.5) -> list[dict]:
    first = date.fromisoformat(start)
    last = date.fromisoformat(end)
    records = []
    day = first
    while day <= last:
        records.append(bar(day.isoformat(), close=close))
        day += timedelta(days=1)
    return records


class FakeClock:
    def __init__(self, epoch: float):
        self.epoch = epoch

    def __call__(self) -> float:
        return self.epoch

    def advance(self, seconds: float) -> None:
        self.epoch += seconds


class FixedClock(FakeClock):
    """上海时区固定时刻：2026-10-09 12:00（UTC 04:00）。"""

    def __init__(self):
        super().__init__(datetime(2026, 10, 9, 4, 0, tzinfo=timezone.utc).timestamp())


# ────────────────────────────────────────────────────────────────────
# DailyBarCache
# ────────────────────────────────────────────────────────────────────


class BarCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = make_store(Path(self.tmp.name))
        self.addCleanup(self.store.close)
        self.clock = FixedClock()
        self.cache = DailyBarCache(self.store, clock=self.clock)

    def test_upsert_normalizes_aliases_and_drops_invalid_rows(self):
        written = self.cache.upsert_bars(
            "600519",
            "a_share",
            "none",
            [
                bar("2026-10-01"),
                {"日期": "20261002", "开盘": 10.5, "最高": 12.0, "最低": 10.0, "收盘": 11.5, "成交量": "2000"},
                {"date": "2026-10-05", "open": 10.0, "high": 11.0, "low": 9.5, "close": 99.0},  # high < close → 非法，丢弃
                bar("2026-10-06", volume=-5.0),  # 负量 → volume 置 None，行保留
                {"date": "不是日期", "open": 1, "high": 2, "low": 0.5, "close": 1.5},  # 丢弃
                {"date": "2026-10-07", "open": 0, "high": 2, "low": 1, "close": 1.5},  # 非正价格 → 丢弃
                {"date": "2026-10-08", "open": float("nan"), "high": 2, "low": 1, "close": 1.5},  # 丢弃
            ],
            provider_id="baostock",
        )
        self.assertEqual(written, 3)
        query = self.cache.query_bars("600519", "a_share", "none", "2026-10-01", "2026-10-31")
        self.assertEqual([row["trade_date"] for row in query["records"]], ["2026-10-01", "2026-10-02", "2026-10-06"])
        self.assertEqual(query["records"][1]["open"], 10.5)
        self.assertEqual(query["records"][1]["volume"], 2000.0)
        self.assertIsNone(query["records"][2]["volume"])
        self.assertEqual(query["provider_id"], "baostock")
        self.assertFalse(query["volume_verified"])

    def test_completed_cutoff_skips_intraday_rows(self):
        written = self.cache.upsert_bars(
            "600519", "a_share", "none",
            bars_between("2026-10-01", "2026-10-09"),
            provider_id="baostock", completed_cutoff="2026-10-08",
        )
        self.assertEqual(written, 8)  # 10-01..10-08；10-09 半成品被跳过
        with self.assertRaises(Invalid):
            self.cache.upsert_bars(
                "600519", "a_share", "none", [bar("2026-10-01")],
                provider_id="baostock", completed_cutoff="not-a-date",
            )

    def test_partition_isolation(self):
        self.cache.upsert_bars("600519", "a_share", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        self.cache.upsert_bars("600519", "a_share", "qfq", bars_between("2026-10-01", "2026-10-02", close=5.0), provider_id="p")
        self.cache.upsert_bars("600519", "index", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        self.cache.upsert_bars("000300", "index", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        stats = self.cache.stats()
        self.assertEqual(stats["total_bars"], 8)
        self.assertEqual(stats["symbols"], 2)
        self.assertEqual(len(stats["breakdown"]), 4)
        none_rows = self.cache.query_bars("600519", "a_share", "none", "2026-10-01", "2026-10-02")
        self.assertEqual(none_rows["records"][0]["close"], 10.5)
        qfq_rows = self.cache.query_bars("600519", "a_share", "qfq", "2026-10-01", "2026-10-02")
        self.assertEqual(qfq_rows["records"][0]["close"], 5.0)

    def test_replace_window_applies_to_all_adjustments(self):
        self.cache.upsert_bars("600519", "a_share", "qfq", bars_between("2026-10-01", "2026-10-02", close=5.0), provider_id="p")
        # 非覆盖写入：旧行保留。
        self.cache.upsert_bars("600519", "a_share", "qfq", bars_between("2026-10-03", "2026-10-04", close=6.0), provider_id="p")
        self.assertEqual(self.cache.stats()["total_bars"], 4)
        # replace_window=True：整窗覆盖，旧复权序列彻底清除。
        self.cache.upsert_bars(
            "600519", "a_share", "qfq", [bar("2026-10-05", close=7.0)],
            provider_id="p", replace_window=True,
        )
        rows = self.cache.query_bars("600519", "a_share", "qfq", "2026-10-01", "2026-10-31")
        self.assertEqual([row["trade_date"] for row in rows["records"]], ["2026-10-05"])
        # none 口径切源时同样支持整窗覆盖。
        self.cache.upsert_bars("600519", "a_share", "none", [bar("2026-10-01")], provider_id="p")
        self.cache.upsert_bars(
            "600519", "a_share", "none", [bar("2026-10-06")], provider_id="p", replace_window=True,
        )
        none_rows = self.cache.query_bars("600519", "a_share", "none", "2026-10-01", "2026-10-31")
        self.assertEqual([row["trade_date"] for row in none_rows["records"]], ["2026-10-06"])

    def test_requires_volume_verified_rejects_unverified_cache(self):
        self.cache.upsert_bars("600519", "a_share", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        plain = self.cache.query_bars("600519", "a_share", "none", "2026-10-01", "2026-10-02")
        self.assertFalse(plain["volume_verified"])
        guarded = self.cache.query_bars(
            "600519", "a_share", "none", "2026-10-01", "2026-10-02", requires_volume_verified=True
        )
        self.assertEqual(guarded["records"], [])
        self.assertFalse(guarded["volume_verified"])
        plan = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-02",
            completed_cutoff="2026-10-02", requires_volume_verified=True,
        )
        self.assertEqual(plan["mode"], "full")
        # 核验写入后可以命中。
        self.cache.invalidate("600519")
        self.cache.upsert_bars(
            "600519", "a_share", "none", bars_between("2026-10-01", "2026-10-02"),
            provider_id="p", volume_verified=True, volume_unit="shares", volume_unit_evidence="合成核验",
        )
        verified = self.cache.query_bars(
            "600519", "a_share", "none", "2026-10-01", "2026-10-02", requires_volume_verified=True
        )
        self.assertTrue(verified["volume_verified"])
        self.assertEqual(verified["volume_unit"], "shares")
        self.assertEqual(len(verified["records"]), 2)

    def test_invalidate_and_stats(self):
        self.cache.upsert_bars("600519", "a_share", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        self.cache.upsert_bars("600519", "a_share", "qfq", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        self.cache.upsert_bars("000300", "index", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p")
        self.assertEqual(self.cache.invalidate("600519", adjustment="qfq"), 2)
        stats = self.cache.stats()
        self.assertEqual(stats["total_bars"], 4)
        self.assertEqual(stats["symbols"], 2)
        self.assertEqual(self.cache.invalidate("600519"), 2)
        self.assertEqual(self.cache.stats()["total_bars"], 2)
        self.assertEqual(self.cache.invalidate("missing"), 0)
        with self.assertRaises(Invalid):
            self.cache.invalidate("")
        with self.assertRaises(Invalid):
            self.cache.invalidate("600519", adjustment="weird")

    def test_plan_hit_incremental_full(self):
        self.cache.upsert_bars(
            "600519", "a_share", "none",
            [bar(day) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]],
            provider_id="p",
        )
        hit = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09"
        )
        self.assertEqual(hit["mode"], "hit")
        self.assertEqual(len(hit["cached_records"]), 7)
        incremental = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-14", completed_cutoff="2026-10-14"
        )
        self.assertEqual(incremental["mode"], "incremental")
        self.assertEqual(incremental["fetch_start"], "2026-10-10")
        self.assertEqual(incremental["fetch_end"], "2026-10-14")
        self.assertEqual(len(incremental["cached_records"]), 7)
        # 窗口完全在缓存之外 → full。
        outside = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-12", "2026-10-14", completed_cutoff="2026-10-14"
        )
        self.assertEqual(outside["mode"], "full")
        # 请求完全落在 completed_cutoff 之后 → full。
        after_cutoff = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-13", "2026-10-16", completed_cutoff="2026-10-09"
        )
        self.assertEqual(after_cutoff["mode"], "full")
        self.assertEqual(after_cutoff["effective_end"], "2026-10-09")

    def test_plan_expected_sessions(self):
        full_rows = [bar(day) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]]
        self.cache.upsert_bars("600519", "a_share", "none", full_rows, provider_id="p")
        hit = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-09",
            completed_cutoff="2026-10-09", expected_sessions=SESSIONS[:7],
        )
        self.assertEqual(hit["mode"], "hit")
        # 缺 10-06 但尾部已覆盖 → full（不能增量拼接中间缺口）。
        self.cache.invalidate("600519")
        self.cache.upsert_bars(
            "600519", "a_share", "none",
            [bar(day) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-07", "2026-10-08", "2026-10-09"]],
            provider_id="p",
        )
        gapped = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-09",
            completed_cutoff="2026-10-09", expected_sessions=SESSIONS[:7],
        )
        self.assertEqual(gapped["mode"], "full")
        # 缺口在尾部之后：缓存到 10-05，sessions 覆盖到 10-09 → incremental 从 10-06 开始。
        self.cache.invalidate("600519")
        self.cache.upsert_bars(
            "600519", "a_share", "none",
            [bar(day) for day in ["2026-10-01", "2026-10-02", "2026-10-05"]],
            provider_id="p",
        )
        tail = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-09",
            completed_cutoff="2026-10-09", expected_sessions=SESSIONS[:7],
        )
        self.assertEqual(tail["mode"], "incremental")
        self.assertEqual(tail["fetch_start"], "2026-10-06")
        self.assertEqual(tail["fetch_end"], "2026-10-09")
        # expected_sessions 包含早于 start 的历史日期时，不误判前置缺口。
        tail_with_earlier = self.cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-09",
            completed_cutoff="2026-10-09",
            expected_sessions=["2026-09-29", "2026-09-30", *SESSIONS[:7]],
        )
        self.assertEqual(tail_with_earlier["mode"], "incremental")
        self.assertEqual(tail_with_earlier["fetch_start"], "2026-10-06")

    def test_plan_qfq_same_day_hit_and_cross_day_full(self):
        self.cache.upsert_bars(
            "600519", "a_share", "qfq",
            [bar(day, close=5.0) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]],
            provider_id="p", replace_window=True,
        )
        # 同一上海自然日（6 小时后仍是 18:00）→ hit。
        same_day = self.cache.plan_fetch(
            "600519", "a_share", "qfq", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09"
        )
        self.assertEqual(same_day["mode"], "hit")
        self.clock.advance(6 * 3600)
        self.assertEqual(
            self.cache.plan_fetch("600519", "a_share", "qfq", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09")["mode"],
            "hit",
        )
        # 跨上海自然日且超过 12 小时 → full（调用方应 replace_window 覆盖刷新）。
        self.clock.epoch = datetime(2026, 10, 10, 1, 0, tzinfo=timezone.utc).timestamp()
        stale = self.cache.plan_fetch(
            "600519", "a_share", "qfq", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09"
        )
        self.assertEqual(stale["mode"], "full")
        # 同一上海自然日但超过 12 小时（00:30 写入、20:30 查询）→ 仍 hit。
        self.cache.invalidate("600519")
        self.clock.epoch = datetime(2026, 10, 8, 16, 30, tzinfo=timezone.utc).timestamp()  # 上海 10-09 00:30
        self.cache.upsert_bars(
            "600519", "a_share", "qfq",
            [bar(day, close=5.0) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]],
            provider_id="p", replace_window=True,
        )
        self.clock.epoch = datetime(2026, 10, 9, 12, 30, tzinfo=timezone.utc).timestamp()  # 上海 10-09 20:30，20 小时后
        late_same_day = self.cache.plan_fetch(
            "600519", "a_share", "qfq", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09"
        )
        self.assertEqual(late_same_day["mode"], "hit")
        # 隔夜 22:00（上海 10-09）→ 次日 09:30（仅 11.5 小时但跨上海自然日）必须 full，绝不隔夜命中 qfq。
        self.cache.invalidate("600519")
        self.clock.epoch = datetime(2026, 10, 9, 14, 0, tzinfo=timezone.utc).timestamp()  # 上海 10-09 22:00
        self.cache.upsert_bars(
            "600519", "a_share", "qfq",
            [bar(day, close=5.0) for day in ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]],
            provider_id="p", replace_window=True,
        )
        self.clock.epoch = datetime(2026, 10, 10, 1, 30, tzinfo=timezone.utc).timestamp()  # 上海 10-10 09:30
        overnight = self.cache.plan_fetch(
            "600519", "a_share", "qfq", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09"
        )
        self.assertEqual(overnight["mode"], "full")

    def test_plan_validation(self):
        with self.assertRaises(Invalid):
            self.cache.plan_fetch("600519", "a_share", "weird", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09")
        with self.assertRaises(Invalid):
            self.cache.plan_fetch("600519", "bond", "none", "2026-10-01", "2026-10-09", completed_cutoff="2026-10-09")
        with self.assertRaises(Invalid):
            self.cache.plan_fetch("600519", "a_share", "none", "2026-10-09", "2026-10-01", completed_cutoff="2026-10-09")
        with self.assertRaises(Invalid):
            self.cache.upsert_bars("", "a_share", "none", [bar("2026-10-01")], provider_id="p")
        with self.assertRaises(Invalid):
            self.cache.upsert_bars("600519", "a_share", "none", [bar("2026-10-01")], provider_id="")
        with self.assertRaises(Invalid):
            self.cache.query_bars("600519", "a_share", "none", "2026-10-09", "2026-10-01")


# ────────────────────────────────────────────────────────────────────
# 共享归一化工具
# ────────────────────────────────────────────────────────────────────


class ProviderCommonTests(unittest.TestCase):
    def test_normalize_maps_aliases_sorts_and_filters(self):
        rows = [
            {"日期": "2026-10-02", "收盘": "11.0", "开盘": "10.0", "最高": "12.0", "最低": "9.0", "成交量": "2000", "成交额": "20000"},
            {"day": "2026-10-01", "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": float("nan")},
            {"date": "2026-09-30", "open": 1, "high": 2, "low": 0.5, "close": 1.5},  # 窗口外
            {"date": "2026-10-05", "open": 1, "high": 2, "low": 0.5, "close": 1.5},  # 窗口外
            {"date": "坏日期", "open": 1, "high": 2, "low": 0.5, "close": 1.5},  # 跳过
            "not-a-dict",
            {"date": "2026-10-02", "open": 3, "high": 4, "low": 2, "close": 3.5},  # 同日期后者覆盖
        ]
        out = provider_common.normalize_ohlcv_records(rows, start_date="2026-10-01", end_date="2026-10-02")
        self.assertEqual([item["date"] for item in out], ["2026-10-01", "2026-10-02"])
        self.assertEqual(out[0]["volume"], None)
        # 同日期后者整行覆盖前者（last-wins）。
        self.assertEqual(out[1]["close"], 3.5)
        self.assertIsNone(out[1]["amount"])
        unbounded = provider_common.normalize_ohlcv_records(rows)
        self.assertEqual([item["date"] for item in unbounded], ["2026-09-30", "2026-10-01", "2026-10-02", "2026-10-05"])
        # 中英文别名：成交量/成交额。
        aliased = provider_common.normalize_ohlcv_records(
            [{"日期": "2026-10-02", "开盘": "10", "最高": "12", "最低": "9", "收盘": "11", "成交量": "2000", "成交额": "20000"}]
        )
        self.assertEqual(aliased[0]["volume"], 2000.0)
        self.assertEqual(aliased[0]["amount"], 20000.0)

    def test_estimate_lookback_bars(self):
        self.assertEqual(provider_common.estimate_lookback_bars(None, None), 120)
        self.assertEqual(provider_common.estimate_lookback_bars("2026-10-01", "2026-10-02"), 20)
        long_window = provider_common.estimate_lookback_bars("2025-01-01", "2026-10-09")
        self.assertGreater(long_window, 250)  # 由调用方自行收紧到接口上限
        self.assertEqual(provider_common.estimate_lookback_bars("bad", "2026-10-09", default_bars=60), 60)


# ────────────────────────────────────────────────────────────────────
# 适配器
# ────────────────────────────────────────────────────────────────────


class CninfoProviderTests(unittest.TestCase):
    def caller(self, *, records=None, error=None):
        calls = []

        def _call(payload):
            calls.append(payload)
            if error is not None:
                raise error
            return {"records": records if records is not None else [{"公告标题": "测试"}]}

        return _call, calls

    def test_announcements_and_profile(self):
        for capability, function in (
            ("announcements", "stock_zh_a_disclosure_report_cninfo"),
            ("company_profile", "stock_profile_cninfo"),
        ):
            _call, calls = self.caller(records=[{"标题": "x"}])
            provider = CninfoProvider(caller=_call)
            response = provider.fetch(
                DataRequest(capability=capability, symbol="600519", principal="alice"), {}
            )
            self.assertEqual(calls[0]["function"], function)
            self.assertEqual(calls[0]["kwargs"], {"symbol": "600519"})
            self.assertEqual(response.provider_id, "cninfo")
            self.assertEqual(response.tier, "L0")
            self.assertEqual(response.capability, capability)
            self.assertEqual(response.records, [{"标题": "x"}])
            self.assertEqual(response.asset_class, "a_share")
            self.assertTrue(response.source_endpoint.startswith("akshare:"))

    def test_contract_and_failures(self):
        _call, _calls = self.caller()
        provider = CninfoProvider(caller=_call)
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="news", symbol="600519"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="announcements", symbol="600519", asset_class="index"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="announcements", symbol=" "), {})
        _call, _calls = self.caller(error=RuntimeError("巨潮不可用"))
        provider = CninfoProvider(caller=_call)
        with self.assertRaises(ProviderUnavailableError) as caught:
            provider.fetch(DataRequest(capability="announcements", symbol="600519"), {})
        self.assertEqual(caught.exception.provider_id, "cninfo")
        _call, _calls = self.caller()
        provider = CninfoProvider(caller=lambda payload: {"nope": 1})
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="announcements", symbol="600519"), {})


class BaoStockProviderTests(unittest.TestCase):
    def fetcher(self, *, rows=None, error=None):
        calls = []

        def _fetch(code, lookback, *, indices=False, adjustment="2"):
            calls.append({"code": code, "lookback": lookback, "indices": indices, "adjustment": adjustment})
            if error is not None:
                raise error
            return rows if rows is not None else [
                bar("2026-09-30"), bar("2026-10-01"), bar("2026-10-02"), bar("2026-10-09"),
            ]

        return _fetch, calls

    def test_daily_none_and_qfq_adjustment_mapping(self):
        _fetch, calls = self.fetcher()
        provider = BaoStockProvider(fetcher=_fetch)
        response = provider.fetch(
            DataRequest(
                capability="daily_ohlcv", symbol="600519", adjustment="none",
                start_date="2026-10-01", end_date="2026-10-02", principal="alice",
            ),
            {},
        )
        self.assertEqual(calls[0]["adjustment"], "3")
        self.assertFalse(calls[0]["indices"])
        self.assertEqual(calls[0]["code"], "600519")
        self.assertEqual(calls[0]["lookback"], 20)  # 小窗口 → 下限 20
        self.assertEqual([row["date"] for row in response.records], ["2026-10-01", "2026-10-02"])
        self.assertEqual(response.provider_id, "baostock")
        self.assertEqual(response.tier, "L1")
        self.assertEqual(response.adjustment, "none")
        # qfq → adjustflag 2；长窗口 lookback 收紧到 250。
        _fetch, calls = self.fetcher()
        provider = BaoStockProvider(fetcher=_fetch)
        provider.fetch(
            DataRequest(
                capability="daily_ohlcv", symbol="600519", adjustment="qfq",
                start_date="2025-01-01", end_date="2026-10-09", principal="alice",
            ),
            {},
        )
        self.assertEqual(calls[0]["adjustment"], "2")
        self.assertEqual(calls[0]["lookback"], 250)

    def test_index_daily(self):
        _fetch, calls = self.fetcher()
        provider = BaoStockProvider(fetcher=_fetch)
        provider.fetch(
            DataRequest(capability="index_daily", symbol="000300", asset_class="index", principal="alice"),
            {},
        )
        self.assertTrue(calls[0]["indices"])
        self.assertEqual(calls[0]["adjustment"], "3")

    def test_contract_rejections(self):
        _fetch, _calls = self.fetcher()
        provider = BaoStockProvider(fetcher=_fetch)
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519", adjustment="hfq"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="000300", asset_class="index"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="index_daily", symbol="600519", asset_class="a_share"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="index_daily", symbol="000300", asset_class="index", adjustment="qfq"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="news", symbol="600519"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="", principal="alice"), {})

    def test_fetcher_errors_become_unavailable(self):
        provider = BaoStockProvider(fetcher=self.fetcher(error=ValueError("Baostock 不可用"))[0])
        with self.assertRaises(ProviderUnavailableError) as caught:
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519"), {})
        self.assertEqual(caught.exception.provider_id, "baostock")
        provider = BaoStockProvider(fetcher=lambda code, lookback, **kwargs: "not-a-list")
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519"), {})

    def test_health_probe(self):
        def boom():
            raise RuntimeError("x")

        provider = BaoStockProvider(fetcher=lambda *args, **kwargs: [{"close": 1}])
        self.assertEqual(provider.check_health({})["status"], "healthy")
        self.assertEqual(BaoStockProvider(health_probe=lambda: True).check_health({})["status"], "healthy")
        self.assertEqual(BaoStockProvider(health_probe=boom).check_health({})["status"], "unhealthy")


class SinaTencentProviderTests(unittest.TestCase):
    CALENDAR_DOC = {
        "source": "sina",
        "source_url": "https://finance.sina.com.cn/realstock/company/klc_td_sh.txt",
        "observed_at": "2026-10-28T02:00:00+00:00",
        "coverage_start": "2026-10-01",
        "coverage_end": "2026-10-14",
        "trading_days": SESSIONS,
        "cache_stale": False,
    }

    def provider(self, *, quote_rows=None, quote_error=None, kline_rows=None, kline_error=None, calendar=None):
        quote_calls = []
        kline_calls = []

        def quote_reader(codes, *, indices=False):
            quote_calls.append({"codes": codes, "indices": indices})
            if quote_error is not None:
                raise quote_error
            return quote_rows if quote_rows is not None else [{"code": codes[0], "price": 10.0}]

        def kline_reader(code, lookback):
            kline_calls.append({"code": code, "lookback": lookback})
            if kline_error is not None:
                raise kline_error
            return kline_rows if kline_rows is not None else [bar("2026-10-01"), bar("2026-10-02"), bar("2026-09-30")]

        def calendar_factory():
            return calendar

        return SinaTencentProvider(
            quote_reader=quote_reader,
            kline_reader=kline_reader,
            calendar_factory=calendar_factory,
        ), quote_calls, kline_calls

    def test_quote_snapshot_asset_classes(self):
        provider, quote_calls, _calls = self.provider()
        response = provider.fetch(
            DataRequest(capability="quote_snapshot", params={"codes": ["600519", "000001"]}, principal="alice"),
            {},
        )
        self.assertEqual(quote_calls[0], {"codes": ["600519", "000001"], "indices": False})
        self.assertEqual(response.records, [{"code": "600519", "price": 10.0}])
        provider.fetch(
            DataRequest(capability="quote_snapshot", symbol="510300", asset_class="etf", principal="alice"), {}
        )
        self.assertEqual(quote_calls[1]["codes"], ["510300"])
        provider.fetch(
            DataRequest(capability="quote_snapshot", symbol="000300", asset_class="index", principal="alice"), {}
        )
        self.assertTrue(quote_calls[2]["indices"])
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="quote_snapshot", principal="alice"), {})

    def test_daily_only_a_share_none(self):
        provider, _quotes, kline_calls = self.provider()
        response = provider.fetch(
            DataRequest(
                capability="daily_ohlcv", symbol="600519",
                start_date="2026-10-01", end_date="2026-10-02", principal="alice",
            ),
            {},
        )
        self.assertEqual(kline_calls[0]["code"], "600519")
        self.assertEqual([row["date"] for row in response.records], ["2026-10-01", "2026-10-02"])
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519", adjustment="qfq"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="510300", asset_class="etf"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="news"), {})

    def test_daily_and_quote_errors_become_unavailable(self):
        provider, _quotes, _calls = self.provider(kline_error=RuntimeError("新浪不可用"))
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519"), {})
        provider, _quotes, _calls = self.provider(quote_error=RuntimeError("新浪不可用"))
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="quote_snapshot", symbol="600519"), {})

    def test_trading_calendar(self):
        calendar = SimpleNamespace(refresh=lambda: dict(self.CALENDAR_DOC))
        provider, _quotes, _calls = self.provider(calendar=calendar)
        response = provider.fetch(
            DataRequest(
                capability="trading_calendar", start_date="2026-10-01", end_date="2026-10-09",
                principal="alice",
            ),
            {},
        )
        self.assertEqual(
            [row["trade_date"] for row in response.records],
            ["2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"],
        )
        self.assertEqual(response.raw_meta["source"], "sina")
        self.assertEqual(response.provider_id, "sina_tencent")

    def test_trading_calendar_unavailable(self):
        def refresh():
            raise CalendarUnavailable("日历不可用")

        calendar = SimpleNamespace(refresh=refresh)
        provider, _quotes, _calls = self.provider(calendar=calendar)
        with self.assertRaises(ProviderUnavailableError) as caught:
            provider.fetch(DataRequest(capability="trading_calendar"), {})
        self.assertEqual(caught.exception.provider_id, "sina_tencent")


class AkShareProviderTests(unittest.TestCase):
    def caller(self, frames):
        calls = []

        def _call(payload):
            calls.append(payload)
            value = frames.get(payload["function"])
            if isinstance(value, Exception):
                raise value
            if value is None:
                raise RuntimeError(f"测试未提供 {payload['function']}")
            return value

        return _call, calls

    def test_daily_a_share_primary_and_fallback(self):
        frames = {"stock_zh_a_daily": {"records": bars_between("2026-10-01", "2026-10-02")}}
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        response = provider.fetch(
            DataRequest(
                capability="daily_ohlcv", symbol="600519", adjustment="qfq",
                start_date="2026-10-01", end_date="2026-10-02", principal="alice",
            ),
            {},
        )
        self.assertEqual(calls[0]["function"], "stock_zh_a_daily")
        self.assertEqual(calls[0]["kwargs"]["symbol"], "sh600519")
        self.assertEqual(calls[0]["kwargs"]["adjust"], "qfq")
        self.assertEqual(calls[0]["kwargs"]["start_date"], "20261001")
        self.assertEqual(len(response.records), 2)
        self.assertEqual(response.provider_id, "akshare")
        self.assertEqual(response.tier, "L1")
        self.assertEqual(response.adjustment, "qfq")
        # 主通道失败 → 回退 stock_zh_a_hist。
        frames = {
            "stock_zh_a_daily": RuntimeError("主通道不可用"),
            "stock_zh_a_hist": {"records": bars_between("2026-10-01", "2026-10-02", close=9.0)},
        }
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        response = provider.fetch(
            DataRequest(capability="daily_ohlcv", symbol="000001", principal="alice"), {}
        )
        self.assertEqual([call["function"] for call in calls], ["stock_zh_a_daily", "stock_zh_a_hist"])
        self.assertEqual(calls[1]["kwargs"]["symbol"], "000001")
        self.assertEqual(calls[0]["kwargs"]["adjust"], "")
        self.assertEqual(response.records[0]["close"], 9.0)
        # 两个通道都失败 → ProviderUnavailableError。
        frames = {"stock_zh_a_daily": RuntimeError("a"), "stock_zh_a_hist": RuntimeError("b")}
        _call, _calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        with self.assertRaises(ProviderUnavailableError) as caught:
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="600519"), {})
        self.assertEqual(set(caught.exception.failure_reasons), {"stock_zh_a_daily", "stock_zh_a_hist"})

    def test_daily_etf_and_index(self):
        frames = {"fund_etf_hist_sina": {"records": bars_between("2026-10-01", "2026-10-02")}}
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        provider.fetch(
            DataRequest(capability="daily_ohlcv", symbol="510300", asset_class="etf", principal="alice"), {}
        )
        self.assertEqual(calls[0]["function"], "fund_etf_hist_sina")
        self.assertEqual(calls[0]["kwargs"]["symbol"], "sh510300")
        with self.assertRaises(ContractMismatchError):
            provider.fetch(
                DataRequest(capability="daily_ohlcv", symbol="510300", asset_class="etf", adjustment="qfq"), {}
            )
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="daily_ohlcv", symbol="000300", asset_class="index"), {})
        frames = {"index_zh_a_hist": {"records": bars_between("2026-10-01", "2026-10-02")}}
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        provider.fetch(
            DataRequest(capability="index_daily", symbol="000300", asset_class="index", principal="alice"), {}
        )
        self.assertEqual(calls[0]["function"], "index_zh_a_hist")
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="index_daily", symbol="600519", asset_class="a_share"), {})

    def test_quote_snapshot_filters_codes(self):
        frames = {
            "stock_zh_a_spot_em": {
                "records": [
                    {"代码": "600519", "名称": "贵州茅台", "最新价": 100.0},
                    {"代码": "000001", "名称": "平安银行", "最新价": 10.0},
                ]
            }
        }
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        response = provider.fetch(
            DataRequest(capability="quote_snapshot", symbol="600519", principal="alice"), {}
        )
        self.assertEqual(calls[0]["function"], "stock_zh_a_spot_em")
        self.assertEqual([row["代码"] for row in response.records], ["600519"])
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="quote_snapshot", asset_class="etf"), {})

    def test_simple_capabilities_and_news(self):
        frames = {
            "stock_financial_abstract": {"records": [{"报告期": "2026-06"}]},
            "stock_zh_a_disclosure_report_cninfo": {"records": [{"公告": "x"}]},
            "stock_profile_cninfo": {"records": [{"公司名称": "贵州茅台"}]},
        }
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        for capability, function in (
            ("financial_summary", "stock_financial_abstract"),
            ("announcements", "stock_zh_a_disclosure_report_cninfo"),
            ("company_profile", "stock_profile_cninfo"),
        ):
            provider.fetch(DataRequest(capability=capability, symbol="600519", principal="alice"), {})
            self.assertEqual(calls[-1]["function"], function)
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="financial_summary", asset_class="etf"), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="financial_summary", symbol=""), {})
        with self.assertRaises(ContractMismatchError):
            provider.fetch(DataRequest(capability="unknown_capability"), {})
        # 响应缺少 records → 不可用。
        provider = AkShareProvider(caller=lambda payload: {"nope": 1})
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="company_profile", symbol="600519"), {})

    def test_news_fallback(self):
        frames = {"stock_info_global_em": RuntimeError("东财新闻不可用"), "stock_info_global_cls": {"records": [{"标题": "快讯"}]}}
        _call, calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        response = provider.fetch(DataRequest(capability="news", principal="alice"), {})
        self.assertEqual([call["function"] for call in calls], ["stock_info_global_em", "stock_info_global_cls"])
        self.assertEqual(response.records, [{"标题": "快讯"}])
        frames = {"stock_info_global_em": RuntimeError("a"), "stock_info_global_cls": RuntimeError("b")}
        _call, _calls = self.caller(frames)
        provider = AkShareProvider(caller=_call)
        with self.assertRaises(ProviderUnavailableError):
            provider.fetch(DataRequest(capability="news", principal="alice"), {})


# ────────────────────────────────────────────────────────────────────
# 进程隔离与白名单 worker（真实本地子进程，零外网）
# ────────────────────────────────────────────────────────────────────

FIXTURE_SOURCE = """
import json
import os
import sys
import time

raw = sys.stdin.read(16384)
payload = json.loads(raw) if raw.strip() else {}
mode = payload.get("mode")
if mode == "sleep":
    pid_file = payload.get("pid_file")
    if pid_file:
        with open(pid_file, "w", encoding="utf-8") as stream:
            stream.write(str(os.getpid()))
    time.sleep(300)
elif mode == "leak":
    sys.stderr.write("boom " + str(payload.get("secret", "")))
    sys.exit(1)
elif mode == "big":
    sys.stdout.write("x" * 500)
elif mode == "badjson":
    sys.stdout.write("this is not json")
elif mode == "ok":
    sys.stdout.write(json.dumps({"records": [{"n": 1}]}))
"""


@contextlib.contextmanager
def fixture_pythonpath(directory: Path):
    """把临时 fixture 目录追加进子进程 PYTHONPATH；其余环境保持 isolation 原样。"""

    real = isolation.utf8_process_env

    def patched(**values):
        env = real(**values)
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = os.pathsep.join([existing, str(directory)]) if existing else str(directory)
        return env

    isolation.utf8_process_env = patched
    try:
        yield
    finally:
        isolation.utf8_process_env = real


class IsolationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.fixture_dir = Path(self.tmp.name) / "fixtures"
        self.fixture_dir.mkdir()
        (self.fixture_dir / "_b2_fixture_worker.py").write_text(FIXTURE_SOURCE, encoding="utf-8")

    def run_fixture(self, payload, **kwargs):
        with fixture_pythonpath(self.fixture_dir):
            return run_isolated_module("_b2_fixture_worker", payload, **kwargs)

    def test_real_worker_whitelist_rejection(self):
        # 真实子进程：校验发生在 import akshare 之前，绝不触网。
        with self.assertRaises(ProviderUnavailableError) as caught:
            run_isolated_module(
                "huohuo.data_plane.akshare_worker", {"function": "os.system", "kwargs": {}}
            )
        self.assertEqual(caught.exception.code, "SUBPROCESS_FAILED")
        self.assertIn("未授权", str(caught.exception))
        with self.assertRaises(ProviderUnavailableError):
            run_isolated_module(
                "huohuo.data_plane.akshare_worker", {"function": "stock_zh_a_hist", "kwargs": []}
            )

    def test_real_worker_input_too_long(self):
        with self.assertRaises(ProviderUnavailableError) as caught:
            run_isolated_module(
                "huohuo.data_plane.akshare_worker",
                {"function": "stock_zh_a_hist", "kwargs": {"symbol": "x" * 20000}},
            )
        self.assertEqual(caught.exception.code, "SUBPROCESS_FAILED")
        self.assertIn("输入上限", str(caught.exception))

    def test_timeout_kills_child(self):
        pid_file = Path(self.tmp.name) / "child.pid"
        started = time.monotonic()
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.run_fixture({"mode": "sleep", "pid_file": str(pid_file)}, timeout=1.0)
        elapsed = time.monotonic() - started
        self.assertEqual(caught.exception.code, "SUBPROCESS_TIMEOUT")
        self.assertTrue(caught.exception.retryable)
        self.assertLess(elapsed, 15.0)
        # 子进程确实被强杀（Linux 下 /proc 消失）。
        if pid_file.exists() and Path("/proc").exists():
            pid = int(pid_file.read_text())
            self.assertFalse(Path(f"/proc/{pid}").exists())

    def test_stderr_secret_redaction(self):
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.run_fixture({"mode": "leak", "secret": SECRET}, secrets=[SECRET])
        message = str(caught.exception)
        self.assertNotIn(SECRET, message)
        self.assertIn("***", message)
        # 不提供 secrets 时原文透传（证明脱敏由调用方触发）。
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.run_fixture({"mode": "leak", "secret": "plain-value"})
        self.assertIn("plain-value", str(caught.exception))

    def test_output_bounds_and_bad_json(self):
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.run_fixture({"mode": "big"}, max_output_bytes=64)
        self.assertEqual(caught.exception.code, "SUBPROCESS_OUTPUT_TOO_LARGE")
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.run_fixture({"mode": "badjson"})
        self.assertEqual(caught.exception.code, "SUBPROCESS_BAD_OUTPUT")
        # 正常 JSON 输出原样返回。
        self.assertEqual(self.run_fixture({"mode": "ok"}), {"records": [{"n": 1}]})

    def test_execute_request_in_process(self):
        class FakeAk:
            def stock_zh_a_hist(self, **kwargs):
                return pd.DataFrame(
                    [
                        {"日期": "2026-10-02", "开盘": 1.0, "收盘": 2.0, "最高": 3.0, "最低": 0.5, "成交量": 10},
                        {"日期": "2026-10-01", "开盘": 1.0, "收盘": 2.0, "最高": 3.0, "最低": 0.5, "成交量": 20},
                    ]
                )

        result = akshare_worker.execute_request(
            {"function": "stock_zh_a_hist", "kwargs": {}}, akshare_module=FakeAk()
        )
        self.assertEqual(result["records"][0]["日期"], "2026-10-02")  # latest_first=False：保持原序
        self.assertEqual(len(result["records"]), 2)
        for payload in (
            {"function": "os.system", "kwargs": {}},
            {"function": "stock_zh_a_hist", "kwargs": []},
            {"function": 42, "kwargs": {}},
            "not-a-dict",
        ):
            with self.assertRaises(ValueError) as caught:
                akshare_worker.execute_request(payload, akshare_module=FakeAk())
            self.assertEqual(str(caught.exception), "未授权或非法的 akshare 接口调用")
        # 白名单成员但模块上不存在 → 同样拒绝。
        with self.assertRaises(ValueError):
            akshare_worker.execute_request(
                {"function": "stock_zh_a_spot_em", "kwargs": {}}, akshare_module=object()
            )


# ────────────────────────────────────────────────────────────────────
# 装配工厂
# ────────────────────────────────────────────────────────────────────


class AssemblyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = make_store(Path(self.tmp.name))
        self.addCleanup(self.store.close)

    def test_create_data_plane_defaults(self):
        registry, gateway, bar_cache = create_data_plane(self.store)
        self.assertEqual(
            {meta.provider_id for meta in registry.metas() if registry.get_provider(meta.provider_id)},
            {"cninfo", "baostock", "sina_tencent", "akshare", "tushare_pro"},
        )
        self.assertIsInstance(bar_cache, DailyBarCache)
        self.assertIs(gateway.bar_cache, bar_cache)
        self.assertIsNone(gateway.completed_cutoff)

    def test_create_data_plane_without_cache_and_custom_providers(self):
        registry, gateway, bar_cache = create_data_plane(self.store, with_bar_cache=False)
        self.assertIsNone(bar_cache)
        self.assertIsNone(gateway.bar_cache)
        registry, gateway, bar_cache = create_data_plane(self.store, providers=[])
        self.assertEqual(
            [meta.provider_id for meta in registry.metas() if registry.get_provider(meta.provider_id)],
            [],
        )
        self.assertIsInstance(bar_cache, DailyBarCache)

    def test_build_builtin_providers_injection(self):
        def fake_caller(payload):
            return {"records": []}

        def fake_transport(endpoint, payload, timeout):
            return {"code": 0, "msg": "", "data": None}

        providers = build_builtin_providers(
            cninfo_caller=fake_caller,
            akshare_caller=fake_caller,
            tushare_transport=fake_transport,
        )
        self.assertEqual(
            [item.meta.provider_id for item in providers],
            ["cninfo", "baostock", "sina_tencent", "akshare", "tushare_pro"],
        )
        self.assertIs(providers[0]._caller, fake_caller)
        self.assertIs(providers[3]._caller, fake_caller)
        self.assertIs(providers[4]._transport, fake_transport)


# ────────────────────────────────────────────────────────────────────
# DataGateway + DailyBarCache 端到端
# ────────────────────────────────────────────────────────────────────


class CountingBarsProvider:
    """按请求窗口逐日返回合成日线的计数 Provider；可注入失败与记录子集。"""

    def __init__(self, meta, *, volume_verified=False):
        self.meta = meta
        self.calls: list[DataRequest] = []
        self.fail = False
        self._volume_verified = volume_verified
        self.record_filter = None  # callable(record) -> bool

    def fetch(self, request, config):
        self.calls.append(request)
        if self.fail:
            raise RuntimeError("上游不可用")
        try:
            records = bars_between(request.start_date, request.end_date)
        except (TypeError, ValueError):
            records = []  # 非法日期：返回空记录，验证缓存层拒绝后退回直连。
        if self.record_filter is not None:
            records = [record for record in records if self.record_filter(record)]
        return DataResponse(
            provider_id=self.meta.provider_id,
            tier="L1",
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            volume_verified=self._volume_verified,
            volume_unit="shares" if self._volume_verified else "unknown",
            volume_unit_evidence="合成核验证据" if self._volume_verified else None,
        )

    def check_health(self, config):
        return {"status": "healthy"}


class GatewayCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = make_store(Path(self.tmp.name))
        self.addCleanup(self.store.close)
        self.registry = DataProviderRegistry(self.store)
        self.clock = FixedClock()
        self.bar_cache = DailyBarCache(self.store, clock=self.clock)
        self.cutoff = ["2026-10-09"]
        self.provider = CountingBarsProvider(self.registry.get_meta("baostock"))
        self.registry.register(self.provider)
        self.gateway = DataGateway(
            self.registry,
            bar_cache=self.bar_cache,
            completed_cutoff=lambda: self.cutoff[0],
        )

    def request(self, start, end, **kwargs):
        return DataRequest(
            capability=kwargs.pop("capability", "daily_ohlcv"),
            symbol=kwargs.pop("symbol", "600519"),
            asset_class=kwargs.pop("asset_class", "a_share"),
            adjustment=kwargs.pop("adjustment", "none"),
            start_date=start,
            end_date=end,
            principal="alice",
            **kwargs,
        )

    def test_disabled_source_never_serves_cached_bars(self):
        request = self.request("2026-10-01", "2026-10-08")
        self.gateway.fetch(request)
        self.registry.update_preferences("alice", [{"provider_id": "baostock", "enabled": False}])
        with self.assertRaises(ProviderUnavailableError) as caught:
            self.gateway.fetch(request)
        self.assertEqual(caught.exception.attempted_providers, [])
        self.assertEqual(len(self.provider.calls), 1)

    def test_priority_switch_same_window_hit_and_fallback(self):
        request = self.request("2026-10-01", "2026-10-08")
        self.gateway.fetch(request)
        other = CountingBarsProvider(self.registry.get_meta("akshare"))
        self.registry.register(other)
        self.registry.update_preferences("alice", [{"provider_id": "akshare", "enabled": True, "priority": 1}])
        fresh = self.gateway.fetch(request)
        self.assertFalse(fresh.cache_hit)
        self.assertEqual(fresh.provider_id, "akshare")
        hit = self.gateway.fetch(request)
        self.assertTrue(hit.cache_hit)
        self.assertEqual(hit.provider_id, "akshare")
        self.assertEqual(len(other.calls), 1)
        # 切回首选源失败时，仍可降级并用次优源覆盖缓存。
        self.registry.update_preferences("alice", [{"provider_id": "baostock", "priority": 1},
                                                   {"provider_id": "akshare", "priority": 2}])
        self.provider.fail = True
        fallback = self.gateway.fetch(request)
        self.assertFalse(fallback.cache_hit)
        self.assertEqual(fallback.provider_id, "akshare")
        self.assertEqual(len(other.calls), 2)

    def test_priority_switch_replaces_cache_including_missing_old_rows(self):
        request = self.request("2026-10-01", "2026-10-08")
        self.gateway.fetch(request)
        other = CountingBarsProvider(self.registry.get_meta("akshare"))
        other.record_filter = lambda record: record["date"] >= "2026-10-05"
        self.registry.register(other)
        self.registry.update_preferences("alice", [{"provider_id": "akshare", "enabled": True, "priority": 1}])
        fresh = self.gateway.fetch(request)
        self.assertFalse(fresh.cache_hit)
        self.assertEqual(fresh.provider_id, "akshare")
        self.assertEqual(other.calls[0].start_date, request.start_date)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 4)
        cached = self.gateway.fetch(self.request("2026-10-05", "2026-10-08"))
        self.assertTrue(cached.cache_hit)
        self.assertEqual(cached.provider_id, "akshare")
        self.assertEqual(len(other.calls), 1)

    def test_full_then_hit_then_incremental(self):
        first = self.gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.assertFalse(first.cache_hit)
        self.assertEqual(len(first.records), 8)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 8)
        self.assertEqual(len(self.provider.calls), 1)
        # 二次请求：零上游调用、零限流令牌。
        second = self.gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.assertTrue(second.cache_hit)
        self.assertEqual(second.source_endpoint, "sqlite.market_daily_bars")
        self.assertEqual(second.provider_id, "baostock")
        self.assertEqual(len(second.records), 8)
        self.assertEqual(len(self.provider.calls), 1)
        # 尾部扩展：只请求缺口区间并合并。
        self.cutoff[0] = "2026-10-14"
        third = self.gateway.fetch(self.request("2026-10-01", "2026-10-14"))
        self.assertFalse(third.cache_hit)
        self.assertEqual(len(self.provider.calls), 2)
        self.assertEqual(self.provider.calls[1].start_date, "2026-10-09")
        self.assertEqual(self.provider.calls[1].end_date, "2026-10-14")
        dates = [record["date"] for record in third.records]
        self.assertEqual(dates[0], "2026-10-01")
        self.assertEqual(dates[-1], "2026-10-14")
        self.assertEqual(len(dates), 14)
        self.assertEqual(len(set(dates)), 14)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 14)
        # 再次请求完整窗口 → 命中。
        hit = self.gateway.fetch(self.request("2026-10-01", "2026-10-14"))
        self.assertTrue(hit.cache_hit)
        self.assertEqual(len(self.provider.calls), 2)

    def test_upstream_failure_never_returns_or_caches_partial(self):
        self.provider.fail = True
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.assertEqual(self.bar_cache.stats()["total_bars"], 0)
        # 已有缓存后上游失败：异常照常抛出，缓存保持原样。
        self.provider.fail = False
        self.gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.provider.fail = True
        self.cutoff[0] = "2026-10-14"
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(self.request("2026-10-01", "2026-10-14"))
        self.assertEqual(self.bar_cache.stats()["total_bars"], 8)

    def test_qfq_cross_day_refresh_replaces_window(self):
        request = self.request("2026-10-01", "2026-10-09", adjustment="qfq")
        first = self.gateway.fetch(request)
        self.assertFalse(first.cache_hit)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 9)
        # 同一上海自然日 → 命中，零上游调用。
        hit = self.gateway.fetch(request)
        self.assertTrue(hit.cache_hit)
        self.assertEqual(len(self.provider.calls), 1)
        # 跨日 → full 刷新；上游这次只返回后半段，整窗覆盖必须清除旧序列。
        self.clock.epoch = datetime(2026, 10, 10, 1, 0, tzinfo=timezone.utc).timestamp()
        self.provider.record_filter = lambda record: record["date"] >= "2026-10-05"
        refreshed = self.gateway.fetch(request)
        self.assertFalse(refreshed.cache_hit)
        self.assertEqual(len(self.provider.calls), 2)
        rows = self.bar_cache.query_bars("600519", "a_share", "qfq", "2026-10-01", "2026-10-09")
        self.assertEqual([row["trade_date"] for row in rows["records"]], SESSIONS[:7][2:])  # 10-05..10-09
        # qfq 全量但响应为空 → 清空陈旧复权缓存。
        self.provider.record_filter = lambda record: False
        self.provider.fail = False
        empty = self.gateway.fetch(request)
        self.assertEqual(empty.records, [])
        self.assertEqual(self.bar_cache.stats()["total_bars"], 0)

    def test_bypass_cache_skips_read_and_write(self):
        response = self.gateway.fetch(self.request("2026-10-01", "2026-10-08", params={"bypass_cache": True}))
        self.assertFalse(response.cache_hit)
        self.assertEqual(len(self.provider.calls), 1)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 0)
        self.gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.assertEqual(self.bar_cache.stats()["total_bars"], 8)

    def test_requires_volume_verified_end_to_end(self):
        self.registry.save_config("alice", "tushare_pro", {"token": SECRET})
        self.registry.update_preferences("alice", [{"provider_id": "tushare_pro", "enabled": True}])
        provider = CountingBarsProvider(self.registry.get_meta("tushare_pro"), volume_verified=True)
        self.registry.register(provider)
        request = self.request("2026-10-01", "2026-10-08", requires_volume_verified=True)
        first = self.gateway.fetch(request)
        self.assertFalse(first.cache_hit)
        self.assertTrue(first.volume_verified)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 8)
        hit = self.gateway.fetch(request)
        self.assertTrue(hit.cache_hit)
        self.assertTrue(hit.volume_verified)
        self.assertEqual(hit.volume_unit, "shares")
        self.assertEqual(len(provider.calls), 1)
        # 未核验源：契约拒绝且不落盘（先清空缓存，避免命中已核验行）。
        self.bar_cache.invalidate("600519")
        unverified = CountingBarsProvider(self.registry.get_meta("tushare_pro"))
        self.registry.register(unverified)
        with self.assertRaises(ProviderUnavailableError):
            self.gateway.fetch(request)
        self.assertEqual(len(unverified.calls), 1)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 0)
        # 缓存层同样拒绝为未核验记录规划命中。
        self.bar_cache.upsert_bars(
            "600519", "a_share", "none", bars_between("2026-10-01", "2026-10-02"), provider_id="p"
        )
        guarded_plan = self.bar_cache.plan_fetch(
            "600519", "a_share", "none", "2026-10-01", "2026-10-02",
            completed_cutoff="2026-10-09", requires_volume_verified=True,
        )
        self.assertEqual(guarded_plan["mode"], "full")

    def test_index_daily_cache_and_invalid_dates_fallback(self):
        response = self.gateway.fetch(
            self.request("2026-10-01", "2026-10-09", capability="index_daily", symbol="000300", asset_class="index")
        )
        self.assertFalse(response.cache_hit)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 9)
        hit = self.gateway.fetch(
            self.request("2026-10-01", "2026-10-09", capability="index_daily", symbol="000300", asset_class="index")
        )
        self.assertTrue(hit.cache_hit)
        self.assertEqual(len(self.provider.calls), 1)
        # 非法日期：缓存层拒绝 → 退回上游直连（B1 行为）。
        response = self.gateway.fetch(self.request("2026-13-01", "2026-13-02"))
        self.assertFalse(response.cache_hit)
        self.assertEqual(len(self.provider.calls), 2)

    def test_gateway_without_cache_matches_b1(self):
        gateway = DataGateway(self.registry)
        response = gateway.fetch(self.request("2026-10-01", "2026-10-08"))
        self.assertFalse(response.cache_hit)
        self.assertEqual(len(self.provider.calls), 1)
        self.assertEqual(self.bar_cache.stats()["total_bars"], 0)

    def test_default_completed_cutoff_and_expected_sessions_passthrough(self):
        from huohuo.data_plane import gateway as gateway_module

        unconfigured_cutoff_gateway = DataGateway(self.registry, bar_cache=self.bar_cache)
        with patch.object(gateway_module, "datetime") as fake_dt:
            fake_dt.now.return_value = datetime(
                2026, 10, 9, 14, 30, tzinfo=gateway_module.ZoneInfo("Asia/Shanghai")
            )
            self.assertEqual(unconfigured_cutoff_gateway._completed_cutoff(), "2026-10-08")
            fake_dt.now.return_value = datetime(
                2026, 10, 9, 16, 5, tzinfo=gateway_module.ZoneInfo("Asia/Shanghai")
            )
            self.assertEqual(unconfigured_cutoff_gateway._completed_cutoff(), "2026-10-09")

        # expected_sessions 经 request.params 透传：只包含实际交易日 SESSIONS[:7] 即可命中缓存。
        self.bar_cache.upsert_bars(
            "600519", "a_share", "none", [bar(day) for day in SESSIONS[:7]], provider_id="baostock"
        )
        hit = self.gateway.fetch(
            self.request("2026-10-01", "2026-10-09", params={"expected_sessions": SESSIONS[:7]})
        )
        self.assertTrue(hit.cache_hit)
        self.assertEqual(len(self.provider.calls), 0)
        # 若 expected_sessions 额外指出缺失 2026-10-03 → 缓存未命中，转全量拉取。
        miss = self.gateway.fetch(
            self.request(
                "2026-10-01", "2026-10-09",
                params={"expected_sessions": [*SESSIONS[:7], "2026-10-03"]},
            )
        )
        self.assertFalse(miss.cache_hit)
        self.assertEqual(len(self.provider.calls), 1)


if __name__ == "__main__":
    unittest.main()

class FreeProviderHealthTests(unittest.TestCase):
    def test_health_results_without_network(self):
        def boom(*args, **kwargs):
            raise RuntimeError("offline")
        factories = (
            lambda reader: SinaTencentProvider(quote_reader=reader),
            lambda reader: BaoStockProvider(fetcher=reader),
            lambda reader: CninfoProvider(caller=lambda payload: {"records": reader()}),
            lambda reader: AkShareProvider(caller=lambda payload: {"records": reader()}),
        )
        for factory in factories:
            for reader, expected in ((lambda *a, **kw: [{"close": 1}], "healthy"),
                                     (lambda *a, **kw: [], "unhealthy"), (boom, "unhealthy")):
                with self.subTest(factory=factory, expected=expected, reader=reader):
                    result = factory(reader).check_health({})
                    self.assertEqual(result["status"], expected)
                    self.assertIsInstance(result["latency_ms"], (int, float))
                    self.assertGreaterEqual(result["latency_ms"], 0)

    def test_akshare_health_falls_back(self):
        calls = []
        def caller(payload):
            calls.append(payload["function"])
            if len(calls) == 1:
                raise RuntimeError("primary unavailable")
            return {"records": [{"close": 1}]}
        result = AkShareProvider(caller=caller).check_health({})
        self.assertEqual(result["status"], "healthy")
        self.assertIn("latency_ms", result)
        self.assertEqual(calls, ["stock_zh_a_daily", "stock_zh_a_hist"])
