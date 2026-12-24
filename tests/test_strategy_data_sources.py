from __future__ import annotations

import io
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest.mock import patch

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
