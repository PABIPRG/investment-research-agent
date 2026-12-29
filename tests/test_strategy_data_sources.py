from __future__ import annotations

import io
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import Mock, patch

from openpyxl import Workbook

from huohuo.market.baostock_minute import read_sdk
from huohuo.market.sector_membership import members_as_of, parse_adjustments
from huohuo.market.theme_snapshot import _match_concept
from huohuo.research_entities.toolbox.context import ToolUnavailable
from huohuo.strategies.data import load_strategy_bars
from huohuo.strategies.history import History


class BaostockMinuteTests(unittest.TestCase):
    class Result:
        error_code = "0"

        def __init__(self, rows):
            self.rows = iter(rows)

        def next(self):
            try:
                self.row = next(self.rows)
                return True
            except StopIteration:
                return False

        def get_row_data(self):
            return self.row

    class Sdk:
        def __init__(self):
            self.calls = []
            self.logged_out = False

        def login(self, **kwargs):
            self.calls.append(("login", kwargs))

            class Login:
                error_code = "0"

            return Login()

        def query_history_k_data_plus(self, symbol, fields, **kwargs):
            self.calls.append(("query", symbol, fields, kwargs))
            return BaostockMinuteTests.Result([
                ["2023-01-03", "20230103100000000", "sh.600519", "1710", "1712", "1708", "1711", "100", "171100", "2"],
                ["2023-01-03", "20230103103000000", "sh.600519", "1711", "1714", "1709", "1712", "80", "136960", "2"],
            ])

        def logout(self):
            self.logged_out = True

    def test_read_uses_fixed_anonymous_query_and_preserves_bar_end_time(self):
        sdk = self.Sdk()
        rows = read_sdk(sdk, "600519", date(2023, 1, 3), date(2023, 1, 3), "30m", adjustment="2")
        self.assertEqual([row["timestamp"] for row in rows], [
            "2023-01-03T10:00:00+08:00",
            "2023-01-03T10:30:00+08:00",
        ])
        self.assertEqual(rows[0]["close"], 1711.0)
        query = sdk.calls[1]
        self.assertEqual(query[1], "sh.600519")
        self.assertIn("time", query[2])
        self.assertEqual(query[3]["frequency"], "30")
        self.assertEqual(query[3]["adjustflag"], "2")
        self.assertTrue(sdk.logged_out)

    def test_history_prefers_qfq_30m_and_marks_its_source(self):
        history = History()
        row = {
            "timestamp": "2023-01-03T10:30:00+08:00", "open": 10.0, "high": 10.2,
            "low": 9.9, "close": 10.1, "volume": 100.0,
        }
        with patch("huohuo.market.baostock_minute.fetch", return_value=[row]) as fetch:
            result = history.intraday("600519", "2023-01-03", "2023-01-03", "30m")
        fetch.assert_called_once_with("600519", date(2023, 1, 3), date(2023, 1, 3), "30m")
        self.assertEqual(result["source"], "baostock:stock.zh.a.30m.qfq")
        self.assertEqual(result["adjustment"], "qfq")

    def test_managed_provider_checks_the_window_and_preserves_each_actual_period(self):
        from huohuo.data_plane import DataRequest, ProviderUnavailableError
        from huohuo.data_plane.providers.baostock import BaoStockProvider
        provider = BaoStockProvider()
        def read(period, start="2020-01-02", end="2027-01-02"):
            return provider.fetch(DataRequest("intraday_ohlcv","600519",adjustment="qfq",
                upstream="baostock",start_date=start,end_date=end,params={"timeframe":period}),{})
        with patch("huohuo.data_plane.providers.strategy.guarded_worker") as worker:
            for minutes in (5, 15, 30, 60):
                period = f"{minutes}m"
                stamp = datetime.fromisoformat("2020-01-02T09:30:00+08:00") + timedelta(minutes=minutes)
                worker.return_value = [dict(timestamp=stamp.isoformat(),open=10,high=11,low=9,close=10,volume=100)]
                response = read(period)
                self.assertEqual(worker.call_args.args,("baostock_minute",dict(code="600519",
                                  start="2020-01-02",end="2027-01-02",timeframe=period)))
                self.assertEqual(response.source_endpoint,f"baostock:stock.zh.a.{period}.qfq")
                self.assertEqual(response.records[0]["timestamp"], stamp.isoformat())
            worker.reset_mock()
            for args in (("1m",), ("5m","2020-01-01","2020-03-30"), ("60m","2020-01-02","2027-01-03")):
                with self.assertRaises(ProviderUnavailableError):
                    read(*args)
            worker.assert_not_called()

    def test_all_four_periods_use_one_login_and_contiguous_bounded_queries(self):
        start, end = date(2020, 1, 2), date(2027, 1, 2)
        for minutes in (5, 15, 30, 60):
            with self.subTest(minutes=minutes):
                sdk = self.Sdk()
                def query(symbol, fields, **kwargs):
                    day = kwargs["start_date"]
                    stamp = datetime.fromisoformat(day+"T09:30") + timedelta(minutes=minutes)
                    return self.Result([[day, stamp.strftime("%Y%m%d%H%M%S000"), symbol,
                        "10", "11", "9", "10", "100", "1000", "2"]])
                sdk.query_history_k_data_plus = Mock(side_effect=query)
                rows = read_sdk(sdk, "600519", start, end, f"{minutes}m")
                cursor = start
                self.assertGreater(len(rows), 1)
                for row, call in zip(rows, sdk.query_history_k_data_plus.call_args_list, strict=True):
                    self.assertEqual(call.kwargs["frequency"], str(minutes))
                    self.assertEqual(call.kwargs["adjustflag"], "2")
                    self.assertEqual(call.kwargs["start_date"], cursor.isoformat())
                    self.assertEqual(row["timestamp"][:10], cursor.isoformat())
                    cursor = date.fromisoformat(call.kwargs["end_date"]) + timedelta(days=1)
                self.assertEqual(cursor, end + timedelta(days=1))
                self.assertEqual(len(sdk.calls), 1)
                self.assertTrue(sdk.logged_out)

    def test_window_and_period_rejected_before_login_and_later_page_failure_is_fatal(self):
        start = date(2020, 1, 2)
        for period, end in (("1m", start), ("5m", date(2027, 1, 3)), ("30m", date(2027, 1, 3))):
            sdk = self.Sdk()
            with self.assertRaises(ValueError):
                read_sdk(sdk, "600519", start, end, period)
            self.assertFalse(sdk.calls)
        sdk = self.Sdk()
        failed = self.Result([])
        failed.error_code = "unavailable"
        sdk.query_history_k_data_plus = Mock(side_effect=[self.Result([]), failed])
        with self.assertRaisesRegex(ValueError, "query unavailable"):
            read_sdk(sdk, "600519", start, date(2027, 1, 2), "5m")
        self.assertTrue(sdk.logged_out)

    def test_legacy_history_and_source_description_keep_period_and_price_basis(self):
        history = History()
        for period in ("5m", "15m", "30m", "60m"):
            with self.subTest(period=period), patch("huohuo.market.baostock_minute.fetch", return_value=[{}]), \
                    patch.object(history.ctx, "call_akshare") as recent:
                result = history.intraday("600519", "2022-01-03", "2023-01-03", period)
                self.assertEqual(result["source"], f"baostock:stock.zh.a.{period}.qfq")
                self.assertEqual(history.data_sources()["intraday_"+period]["historical"]["timeframe"], period)
                recent.assert_not_called()
        with patch("huohuo.market.baostock_minute.fetch", return_value=[]), \
                patch.object(history.ctx, "call_akshare") as recent:
            with self.assertRaises(ToolUnavailable):
                history.intraday("600519", "2022-01-03", "2023-01-03", "15m")
            recent.assert_not_called()

    def test_recent_30m_uses_fast_recent_provider_without_waiting_for_baostock(self):
        history = History()
        start = (datetime.now(timezone.utc).date() - timedelta(days=10)).isoformat()
        with patch("huohuo.market.baostock_minute.fetch") as fetch, patch.object(
            history.ctx, "call_akshare", return_value=[]
        ) as recent:
            result = history.intraday("600519", start, start, "30m")
        fetch.assert_not_called()
        recent.assert_called_once()
        self.assertEqual(result["source"], "akshare.stock_zh_a_minute")
        self.assertEqual(result["adjustment"], "none")

    def test_history_does_not_claim_baostock_coverage_before_2020(self):
        history = History()
        with patch("huohuo.market.baostock_minute.fetch") as fetch, patch.object(
            history.ctx, "call_akshare", return_value=[]
        ) as recent:
            result = history.intraday("600519", "2019-12-02", "2019-12-03", "30m")
        fetch.assert_not_called()
        recent.assert_called_once()
        self.assertEqual(result["source"], "akshare.stock_zh_a_minute")
        self.assertEqual(result["adjustment"], "none")

    def test_long_history_failure_never_falls_back_to_recent_unadjusted_bars(self):
        history = History()
        with patch("huohuo.market.baostock_minute.fetch", side_effect=ValueError("throttled")), patch.object(
            history.ctx, "call_akshare"
        ) as recent:
            with self.assertRaisesRegex(ToolUnavailable, "未回退到仅近期"):
                history.intraday("600519", "2024-01-02", "2025-12-31", "30m")
        recent.assert_not_called()


class CoverageTests(unittest.TestCase):
    def test_seven_calendar_years_across_leap_years_and_schedule_boundaries(self):
        from huohuo.contracts import Invalid
        from huohuo.strategies.schedule import DEFAULT
        from huohuo.strategies.validation import validate
        today = date(2030, 12, 31)
        for start, end in (("2020-01-02", "2027-01-02"), ("2021-03-01", "2028-03-01"),
                           ("2020-02-29", "2027-02-28"), ("2017-02-28", "2024-02-29"),
                           ("2019-03-01", "2026-03-01"), ("2024-01-01", "2024-02-10")):
            payload = dict(strategy_id="test", revision=1, start_date=start, end_date=end)
            self.assertEqual(validate("backtest", payload, today), payload)
        for start, end in (("2020-01-01", "2027-01-02"), ("2020-02-29", "2027-03-01"),
                           ("2017-02-27", "2024-02-29"), ("2020-03-01", "2027-03-02"),
                           ("2024-01-01", "2024-02-09"), ("2030-01-01", "2031-01-01")):
            with self.subTest(start=start, end=end), self.assertRaises(Invalid):
                validate("backtest", dict(strategy_id="test", revision=1, start_date=start, end_date=end), today)
        self.assertEqual(validate("schedule", dict(DEFAULT, lookback_days=2557), today)["lookback_days"], 2557)
        with self.assertRaises(Invalid):
            validate("schedule", dict(DEFAULT, lookback_days=2558), today)

    def test_unbound_and_plan_agree_at_45_day_boundary_and_keep_one_minute_recent(self):
        from types import SimpleNamespace
        from huohuo.data_plane.agreement_targets import strategy_needs
        end = date(2026, 12, 28)
        gateway = SimpleNamespace(current=None, _completed_cutoff=lambda: end.isoformat(), fetch=Mock())
        gateway.fetch.return_value = Mock(records=[], source_endpoint="", provider_id="", adjustment="", volume_unit="")
        history = History(gateway, "owner")
        history._sessions = lambda *_: [end.isoformat()]
        for period in ("1m", "5m", "15m", "30m", "60m"):
            for count in (45, 46, 365):
                with self.subTest(period=period, count=count):
                    start = (end - timedelta(days=count)).isoformat()
                    expected = "qfq" if period != "1m" and count > 45 else "none"
                    record = dict(securities=[{}], kind="composable", rule=dict(timeframe=period))
                    self.assertEqual(strategy_needs(record, {"lookback_days":count})[0]["adjustment"], expected)
                    history.intraday("600519", start, end.isoformat(), period)
                    self.assertEqual(gateway.fetch.call_args.args[0].adjustment, expected)
        gateway.fetch.reset_mock()
        with self.assertRaisesRegex(ToolUnavailable, "2020-01-02"):
            history.intraday("600519", "2019-12-31", "2020-05-01", "5m")
        gateway.fetch.assert_not_called()

    def test_approved_short_window_stays_adjusted_and_old_recent_grant_cannot_expand(self):
        from types import SimpleNamespace as Obj
        end = "2026-12-28"
        need = dict(capability="intraday_ohlcv", adjustment="qfq")
        run = Obj(approved=Obj(target=Obj(needs=[need])))
        gateway = Obj(current=run, _completed_cutoff=lambda: end, fetch=Mock())
        gateway.fetch.return_value = Mock(records=[], source_endpoint="", provider_id="", adjustment="qfq",volume_unit="")
        history = History(gateway, "owner")
        history._sessions = lambda *_:[end]
        for period in ("5m", "15m", "30m", "60m"):
            need["adjustment"] = "qfq"
            history.intraday("600519", "2026-11-18", end, period)
            self.assertEqual(gateway.fetch.call_args.args[0].adjustment, "qfq")
            need["adjustment"] = "none"
            gateway.fetch.reset_mock()
            with self.assertRaisesRegex(ToolUnavailable, "不能拼接"):
                history.intraday("600519", "2025-01-02", end, period)
            gateway.fetch.assert_not_called()

    def test_truncated_source_window_is_rejected_instead_of_backtesting_a_fragment(self):
        class Provider:
            def intraday(self, *_args):
                return {
                    "records": [{
                        "timestamp": "2023-01-03T10:30:00+08:00", "open": 10.0, "high": 10.2,
                        "low": 9.9, "close": 10.1, "volume": 100.0,
                    }],
                    "source": "synthetic:partial",
                    "adjustment": "none",
                }

        with self.assertRaisesRegex(ToolUnavailable, "未覆盖请求"):
            load_strategy_bars(
                Provider(), "600519", "2022-01-04", "2023-01-03", "30m", lambda: 1.0
            )


def workbook(rows):
    book = Workbook()
    sheet = book.active
    sheet.append(["开始日期", "结束日期", "样本代码", "样本简称", "所属行业", "调整类型"])
    for row in rows:
        sheet.append(row)
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


class SectorMembershipTests(unittest.TestCase):
    def setUp(self):
        self.content = workbook([
            ["2023-01-01", "2023-06-30", 1, "甲", "工业", "OLD"],
            ["2023-01-01", "2023-06-30", 2, "乙", "工业", "OLD"],
            ["2023-01-01", "2023-06-30", 300001, "丙", "工业", "+"],
            ["2023-01-01", "2023-06-30", 3, "调出", "工业", "-"],
            ["2023-03-01", "2023-03-15", 300002, "临时纳入", "工业", "+"],
            ["2023-03-01", "2023-03-15", 2, "乙", "工业", "-"],
            ["2023-07-01", "2023-12-31", 1, "甲", "工业", "OLD"],
            ["2023-07-01", "2023-12-31", 300001, "丙", "工业", "OLD"],
            ["2023-07-01", "2023-12-31", 300002, "临时纳入", "工业", "OLD"],
            ["2023-07-01", "2023-12-31", 688001, "丁", "工业", "+"],
            ["2023-07-01", "2023-12-31", 9, "只作备选", "工业", "备选"],
        ])
        self.session = type("Session", (), {
            "get": lambda *_args, **_kwargs: type("Response", (), {
                "status_code": 200, "url": "https://www.cnindex.com.cn/sample-detail/download-adjustment",
                "content": self.content,
            })()
        })()

    def test_official_adjustment_types_are_parsed_and_alternates_excluded(self):
        records = parse_adjustments(self.content)
        self.assertEqual(len(records), 10)
        self.assertTrue(all(item["type"] in {"OLD", "+", "-"} for item in records))
        self.assertTrue(all(len(item["code"]) == 6 for item in records))

    def test_as_of_rebuild_uses_retained_and_entrants_then_temporary_changes(self):
        result = members_as_of("970035", "2023-03-10", session=self.session, clock=lambda: 1.0)
        self.assertEqual([item["code"] for item in result["members"]], ["000001", "300001", "300002"])
        self.assertEqual(result["temporary_periods"], [["2023-03-01", "2023-03-15"]])
        self.assertEqual(result["coverage"], ["2023-01-01", "2023-12-31"])
        self.assertEqual(result["warnings"], [])
        self.assertEqual(result["current_catalog_sample_size"], 50)
        self.assertEqual(result["member_count"], 3)  # 合成表只有 3 只，不能冒充 50 只。
        self.assertEqual(result["source"], "cni:historical-sample-adjustment")

    def test_next_period_is_not_backfilled_into_previous_period(self):
        before = members_as_of("970035", "2023-06-30", session=self.session, clock=lambda: 1.0)
        after = members_as_of("970035", "2023-07-03", session=self.session, clock=lambda: 1.0)
        self.assertEqual([item["code"] for item in before["members"]], ["000001", "000002", "300001"])
        self.assertEqual([item["code"] for item in after["members"]], ["000001", "300001", "300002", "688001"])
        with self.assertRaisesRegex(ToolUnavailable, "不覆盖"):
            members_as_of("970035", "2022-12-30", session=self.session, clock=lambda: 1.0)

    def test_official_index_aliases_do_not_substitute_cpo_with_a_broad_sector(self):
        from huohuo.market.sector_membership import official_index_for

        self.assertEqual(official_index_for("光伏板块"), "970035")
        self.assertEqual(official_index_for("航天板块"), "CN5082")
        self.assertIsNone(official_index_for("CPO板块"))

    def test_newer_complete_overlapping_period_supersedes_older_base_not_adds_to_it(self):
        content = workbook([
            ["2023-01-01", "2023-06-30", 1, "甲", "工业", "OLD"],
            ["2023-01-01", "2023-06-30", 2, "乙", "工业", "OLD"],
            ["2023-01-01", "2023-06-30", 3, "丙", "工业", "+"],
            ["2023-03-01", "2023-03-15", 1, "甲", "工业", "OLD"],
            ["2023-03-01", "2023-03-15", 4, "丁", "工业", "+"],
            ["2023-03-01", "2023-03-15", 2, "乙", "工业", "-"],
        ])
        session = type("Session", (), {
            "get": lambda *_args, **_kwargs: type("Response", (), {
                "status_code": 200, "url": "https://www.cnindex.com.cn/sample-detail/download-adjustment",
                "content": content,
            })()
        })()
        result = members_as_of("970035", "2023-03-10", session=session, clock=lambda: 1.0)
        self.assertEqual([item["code"] for item in result["members"]], ["000001", "000004"])
        self.assertEqual(result["base_period"], ["2023-03-01", "2023-03-15"])

    def test_history_exposes_the_source_catalog_and_constituent_reader(self):
        history = History()
        sources = history.data_sources()
        self.assertEqual(sources["intraday_30m"]["historical"]["provider"], "BaoStock")
        self.assertEqual(sources["sector_history"][0]["index_code"], "970035")
        with patch("huohuo.market.sector_membership.members_as_of", return_value={"ok": True}) as reader:
            self.assertEqual(history.constituents("970035", "2023-03-10"), {"ok": True})
        reader.assert_called_once_with("970035", "2023-03-10", clock=reader.call_args.kwargs["clock"])

    def test_universe_routes_names_by_capability_not_by_hardcoded_theme(self):
        history = History()
        with patch(
            "huohuo.market.sector_membership.current_members",
            return_value={"canonical_name": "国证航天", "members": [], "snapshot_kind": "current_snapshot"},
        ) as current:
            result = history.universe("航天板块")
        self.assertEqual(result["canonical_name"], "国证航天")
        current.assert_called_once()
        with patch(
            "huohuo.market.sector_membership.members_as_of",
            return_value={"index_name": "深证光伏", "index_code": "970035", "members": []},
        ) as historical:
            result = history.universe("光伏板块", "2024-05-20")
        self.assertTrue(result["historical_backtest"])
        historical.assert_called_once()
        with patch(
            "huohuo.market.theme_snapshot.current_snapshot",
            return_value={"canonical_name": "共封装光学(CPO)", "members": [], "snapshot_kind": "current_snapshot"},
        ) as snapshot:
            result = history.universe("CPO板块")
        self.assertEqual(result["snapshot_kind"], "current_snapshot")
        snapshot.assert_called_once()
        with self.assertRaisesRegex(ToolUnavailable, "没有已接入的历史成分来源"):
            history.universe("CPO板块", "2024-05-20")

    def test_concept_resolution_accepts_cpo_alias_but_rejects_ambiguous_theme(self):
        class Frame:
            def to_dict(self, _kind):
                return [
                    {"name": "共封装光学(CPO)", "code": "309049"},
                    {"name": "商业航天", "code": "309130"},
                    {"name": "航天概念", "code": "308001"},
                ]

        self.assertEqual(_match_concept(Frame(), "CPO板块")["code"], "309049")
        self.assertEqual(_match_concept(Frame(), "商业航天")["code"], "309130")
        with self.assertRaisesRegex(ToolUnavailable, "多个同花顺概念"):
            _match_concept(Frame(), "航天")


if __name__ == "__main__":
    unittest.main()
