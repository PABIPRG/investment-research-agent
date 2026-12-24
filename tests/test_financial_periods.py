"""离线验证财务摘要的期间、披露日与分页，不加载数据源或业务实例。"""

import json
from pathlib import Path
import runpy
import unittest


# 直接加载纯转换，隔离运行时无需导入研究实体包的 Pydantic 模型。
module = Path(__file__).resolve().parents[1] / "sidecar/huohuo/research_entities/financial_periods.py"
select_financial_records = runpy.run_path(str(module))["select_financial_records"]


def wide(columns, count=83):
    dates = [f"{year}{end}" for year in range(2026, 2000, -1)
             for end in ("1231", "0930", "0630", "0331")]
    return [
        {"选项": "盈利能力", "指标": f"指标{i}", "单位": "%",
         **{dates[j]: i * 100 + j for j in reversed(range(columns))}}
        for i in range(count)
    ]


def report(end, announcement, roe=0):
    return {"end_date": end, "ts_code": "600519.SH", "ann_date": announcement, "roe": roe}


def select(records, **kwargs):
    return select_financial_records(
        records, **{"periods": 3, "code": "600519", "provider_id": "akshare", **kwargs}
    )


def page_bytes(rows, info):
    return len(json.dumps({**info, "records": rows}, ensure_ascii=False, sort_keys=True,
                          separators=(",", ":"), allow_nan=False).encode())


class FinancialPeriodTests(unittest.TestCase):
    def test_wide_history_selects_columns_without_truncating_indicators(self):
        for columns in (71, 77, 83):
            with self.subTest(columns=columns):
                records = wide(columns)
                original = json.dumps(records)
                rows, info = select(records)
                self.assertEqual(info["report_periods"], ["20261231", "20260930", "20260630"])
                self.assertEqual(info["missing_periods"], [])
                self.assertEqual(info["latest_period"], "20261231")
                self.assertFalse({"code", "provider_id", "periods"} & info.keys())
                self.assertIsNone(info["next_cursor"])
                self.assertEqual(len(rows), 83)
                for i, row in enumerate(rows):
                    self.assertEqual(row, {"选项": "盈利能力", "指标": f"指标{i}", "单位": "%",
                                           "20261231": i * 100, "20260930": i * 100 + 1,
                                           "20260630": i * 100 + 2})
                self.assertEqual(json.dumps(records), original)

    def test_missing_quarter_is_not_replaced_by_an_older_column(self):
        records = [
            {"指标": "收入", "20261231": None, "20260930": 0, "20260630": None, "20260331": 5,
             "20251231": 7, "20261131": 8, "20261031": 9},
            {"指标": "利润", "20261231": "--", "20260930": None, "20260630": "", "20260331": 1},
        ]
        rows, info = select(records, provider_id="tushare_pro")
        self.assertEqual(info["report_periods"], ["20260930", "20260331"])
        self.assertEqual(info["missing_periods"], ["20260630"])
        self.assertEqual(rows, [{"指标": "收入", "20260930": 0, "20260331": 5},
                                {"指标": "利润", "20260930": None, "20260331": 1}])

    def test_annual_range_crosses_gaps_and_respects_the_requested_end(self):
        records = [{"指标": "毛利率", "20260930": 7, "20251231": 6, "20231231": 5, "20221231": 4}]
        rows, info = select(records, frequency="annual", as_of="20261010")
        self.assertEqual(info["report_periods"], ["20251231", "20231231"])
        self.assertEqual(info["missing_periods"], ["20241231"])
        self.assertEqual(rows, [{"指标": "毛利率", "20251231": 6, "20231231": 5}])
        rows, info = select(records, frequency="annual", as_of="20241231", periods=1)
        self.assertEqual(rows, [])
        self.assertIsNone(info["latest_period"])
        self.assertEqual(info["missing_periods"], ["20241231"])

    def test_tushare_filters_disclosure_dates_before_selecting_or_sorting(self):
        records = [
            report("20251231", "20260328", 1),
            report("20260930", "20261026", 2),
            report("20260630", "20260820", 3),
            report("20260630", "20261010", 4),
            report("20250630", "20250820", 5),
            report("20260630", "20260901", 0),
        ]
        rows, info = select(records, provider_id="tushare_pro", as_of="20261009")
        self.assertEqual(rows, [records[2], records[5]])
        self.assertEqual(info["report_periods"], ["20260630"])
        self.assertEqual(info["missing_periods"], ["20260930", "20260331"])
        rows, info = select(records, provider_id="tushare_pro", as_of="20260930")
        self.assertEqual(rows, [records[2], records[5]])
        self.assertEqual(info["report_periods"], ["20260630"])
        self.assertEqual(info["latest_period"], "20260630")
        self.assertEqual(info["missing_periods"], ["20260930", "20260331"])

    def test_disclosure_on_cutoff_included_and_future_period_excluded(self):
        records = [report("20260930", None), report("20260630", "20260820")]
        rows, info = select(records, as_of="20260820", periods=1)
        self.assertEqual(rows, [records[1]])
        self.assertEqual(info["report_periods"], ["20260630"])

    def test_disclosure_and_unit_columns_preserved_without_inventing_values(self):
        records = [
            {**report("2025-12-31", "2026-03-10", 13), "currency": "USD", "eps": None},
            {**report("20251231", "20260310", 18), "f_ann_date": "20260415"},
        ]
        rows, info = select(records, as_of="20260331", periods=2)
        self.assertEqual(rows, [records[0]])
        self.assertEqual(info["report_periods"], ["20251231"])
        self.assertEqual(info["missing_periods"], ["20260331"])

    def test_disclosure_in_a_wide_row_applies_to_each_column_and_is_not_a_metric(self):
        records = [
            {"指标": "公告日期", "20260930": "20261025", "20260630": "20260825", "20260331": "20260415"},
            {"指标": "净利润", "20260930": 7, "20260630": 5, "20260331": None},
        ]
        rows, info = select(records, as_of="20260930")
        self.assertEqual(info["report_periods"], ["20260630"])
        self.assertEqual(info["missing_periods"], ["20260930", "20260331"])
        self.assertEqual(rows, [{"指标": "公告日期", "20260630": "20260825"},
                                {"指标": "净利润", "20260630": 5}])

    def test_empty_or_metadata_only_input_never_claims_period_coverage(self):
        for records in ([], [{"指标": "收入", "20260331": None}],
                        [{**report("20260331", None, None), "update_flag": "1", "单位": "%"}]):
            with self.subTest(records=records):
                rows, info = select(records, as_of="20260331", periods=2)
                self.assertEqual(rows, [])
                self.assertEqual(info["report_periods"], [])
                self.assertEqual(info["missing_periods"], ["20260331", "20251231"])
                self.assertIsNone(info["latest_period"])
                self.assertIsNone(info["next_cursor"])

    def test_announcement_alone_is_not_report_period_evidence(self):
        for record in ({"ts_code": "600519.SH", "ann_date": "20241231", "roe": 30.5},
                       {"指标": "利润", "20260230": 1}, {"指标": "收入", "20260131": 2}):
            with self.subTest(record=record), self.assertRaisesRegex(ValueError, "报告期"):
                select([record])

    def test_invalid_parameters_and_mixed_symbols_are_rejected(self):
        for params in ({"periods": 0}, {"periods": True}, {"periods": 21}, {"as_of": "20260229"},
                       {"as_of": "2026-03-31"}, {"frequency": "month"}, {"max_bytes": -1}):
            with self.subTest(params=params), self.assertRaises(ValueError):
                select(wide(4, 1), **params)
        for code in ("000001", "600519.SZ"):
            with self.subTest(code=code), self.assertRaises(ValueError):
                select([report("20251231", "20260328")], code=code)


class FinancialPaginationTests(unittest.TestCase):
    def test_wide_and_per_period_pages_reassemble_losslessly_within_byte_limit(self):
        reports = [report("20260630", "20260820", i) for i in range(18)]
        reports.append(report("20260331", "20260423", 0))
        for records in (wide(83, 86), reports):
            expected, full_info = select(records)
            cursor = None
            combined = []
            while True:
                rows, info = select(records, cursor=cursor, max_bytes=750)
                self.assertTrue(rows)
                self.assertLessEqual(page_bytes(rows, info), 750)
                self.assertEqual(info["data_version"], full_info["data_version"])
                self.assertEqual(info["report_periods"], full_info["report_periods"])
                self.assertEqual(info["total_records"], len(expected))
                combined.extend(rows)
                self.assertLessEqual(len(combined), len(expected))
                cursor = info["next_cursor"]
                if not cursor:
                    break
            self.assertGreater(len(combined), len(rows))
            self.assertEqual(combined, expected)

    def test_default_budget_is_safe_for_large_utf8_data(self):
        records = wide(83, 400)
        rows, info = select(records, periods=20)
        self.assertLessEqual(page_bytes(rows, info), 60_000)
        self.assertTrue(info["next_cursor"])
        self.assertLess(len(rows), len(records))

    def test_exact_budget_uses_null_cursor_without_reserving_another_page(self):
        records = wide(4, 4)
        rows, info = select(records)
        size = page_bytes(rows, info)
        self.assertEqual(select(records, max_bytes=size), (rows, info))
        first, meta = select(records, max_bytes=size - 1)
        self.assertLess(page_bytes(first, meta), size)
        last, end = select(records, max_bytes=size - 1, cursor=meta["next_cursor"])
        self.assertIsNone(end["next_cursor"])
        self.assertEqual(first + last, rows)

    def test_cursor_rejects_changes_to_range_identity_input_or_offset(self):
        records = wide(77, 15)
        first, info = select(records, max_bytes=720)
        token = info["next_cursor"]
        self.assertTrue(token)
        reordered = [dict(reversed(row.items())) for row in records]
        self.assertEqual(select(reordered, max_bytes=720), (first, info))
        for change in ({"code": "000001"}, {"provider_id": "tushare_pro"}, {"periods": 2},
                       {"frequency": "annual"}, {"as_of": "20261231"}, {"max_bytes": 721},
                       {"cursor": ""}, {"cursor": "999999"}, {"cursor": token[:-1] + "!"},
                       {"cursor": token + "0"}, {"cursor": "0" * len(token)}):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "游标"):
                select(records, **{"cursor": token, "max_bytes": 720, **change})
        for day in ("20261231", "20191231"):
            revised = [*records[:-1], {**records[-1], day: -1}]
            with self.subTest(day=day), self.assertRaisesRegex(ValueError, "版本"):
                select(revised, max_bytes=720, cursor=token)

    def test_oversized_record_fails_with_a_specific_reason(self):
        with self.assertRaisesRegex(ValueError, "单条"):
            select([{"指标": "净利润" * 7000, "20251231": 1}])


if __name__ == "__main__":
    unittest.main()
