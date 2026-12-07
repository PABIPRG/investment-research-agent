"""Optional premarket breadth and industry context keeps partials explicit."""
import unittest
from unittest.mock import patch

import pandas as pd

from huohuo.market.market_context import fetch_breadth, fetch_industry_context


class MarketBreadthTests(unittest.TestCase):
    def test_counts_full_snapshot_and_marks_limit_candidates(self):
        raw = {
            "data": {
                "total": 4,
                "diff": [
                    {"f12": "600001", "f14": "主板示例", "f3": 10.0},
                    {"f12": "600002", "f14": "主板下跌", "f3": -10.0},
                    {"f12": "300001", "f14": "创业示例", "f3": 1.0},
                    {"f12": "300002", "f14": "创业下跌", "f3": -1.0},
                ],
            }
        }
        with patch("huohuo.market.market_context.read_json", return_value=raw):
            result = fetch_breadth()
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["complete"])
        self.assertFalse(result["time_known"])
        self.assertEqual(result["data"]["up_count"], 2)
        self.assertEqual(result["data"]["down_count"], 2)
        self.assertEqual(result["data"]["limit_up_candidates"], 1)
        self.assertEqual(result["data"]["limit_down_candidates"], 1)


class IndustryContextTests(unittest.TestCase):
    def test_strength_and_flow_share_the_same_source_snapshot(self):
        frame = pd.DataFrame(
            [
                {"行业": "半导体", "行业-涨跌幅": "3.5", "净额": "12.4", "领涨股": "示例A"},
                {"行业": "影视", "行业-涨跌幅": "-1.2", "净额": "-3.1", "领涨股": "示例B"},
                {"行业": "银行", "行业-涨跌幅": "0.4", "净额": "8.0", "领涨股": "示例C"},
            ]
        )
        with patch("akshare.stock_fund_flow_industry", return_value=frame):
            result = fetch_industry_context()
        self.assertEqual(result["status"], "ok")
        self.assertFalse(result["complete"])
        self.assertEqual(result["data"]["board_count"], 3)
        self.assertEqual(result["data"]["top_by_change"][0]["board"], "半导体")
        self.assertEqual(result["data"]["bottom_by_change"][0]["board"], "影视")
        self.assertEqual(result["data"]["top_by_net_flow"][0]["board"], "半导体")
        self.assertEqual(result["data"]["net_flow_unit"], "source_native_unknown")


if __name__ == "__main__":
    unittest.main()
