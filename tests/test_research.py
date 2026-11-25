import unittest
from unittest.mock import patch

import requests
from huohuo.contracts import Invalid
from huohuo.research import fetch_snapshot, snapshot
from huohuo.research_partner.source_adapters import validate_quote_document

SCOPE = {"entity_id": "SEC:CN:A:002518", "exchange": "SZSE", "operation": "quote_snapshot"}


class ResearchTests(unittest.TestCase):
    def test_non_stock_codes_are_rejected(self):
        for code, exchange in (("399001", "SZSE"), ("159915", "SZSE"), ("510300", "SSE"), ("110001", "SSE")):
            with self.assertRaises(Invalid):
                snapshot({"entity_id": "SEC:CN:A:" + code, "exchange": exchange, "operation": "quote_snapshot"})

    def test_malformed_and_rejected_responses_are_not_empty(self):
        scope = {"entity_id": "SEC:CN:A:600519", "exchange": "SSE", "operation": "quote_snapshot"}
        for raw in ({}, {"rc": 1, "data": None}, {"data": {}}, {"data": {"diff": [None]}}):
            self.assertEqual("error", snapshot(scope, lambda _: (raw, "https://example.invalid/fixture"))["status"])
        self.assertEqual("empty", snapshot(scope, lambda _: ({"rc": 0, "data": {"diff": []}}, "https://example.invalid/fixture"))["status"])

    def test_deterministic_calculation_and_source(self):
        def loader(_):
            return {"data": {"diff": [{"f12": "002518", "f14": "测试证券", "f2": 12.1, "f18": 10, "f124": 1700000000}]}}, "https://example.invalid/fixture"
        result = snapshot(SCOPE, loader)
        self.assertEqual("ok", result["status"])
        self.assertEqual("2.1", result["values"]["change"])
        self.assertEqual("21.0000", result["values"]["change_percent"])
        self.assertTrue(result["data_as_of"])
        self.assertEqual(SCOPE, result["scope"])

    def test_missing_is_not_zero(self):
        result = snapshot(SCOPE, lambda _: ({"data": {"diff": [{"f12": "002518", "f2": "-", "f18": 10}]}}, "fixture"))
        self.assertEqual("unavailable", result["status"])
        self.assertNotIn("values", result)

    def test_failure_is_not_empty(self):
        def fail(_):
            raise TimeoutError("sensitive details must not be returned")
        result = snapshot(SCOPE, fail)
        self.assertEqual("error", result["status"])
        self.assertNotIn("sensitive", str(result))
        self.assertEqual("empty", snapshot(SCOPE, lambda _: ({"data": {"diff": []}}, "fixture"))["status"])

    def test_scope_identity_not_reparsed(self):
        with self.assertRaises(Invalid):
            snapshot({**SCOPE, "exchange": "SSE"})

    def test_eastmoney_failure_falls_back_to_sina_and_passes_quote_validation(self):
        scope = {"entity_id": "SEC:CN:A:600519", "exchange": "SSE", "operation": "quote_snapshot"}
        sina_line = (
            'var hq_str_sh600519="贵州茅台,1480.00,1485.75,1439.00,1488.00,1435.00,'
            '1438.99,1439.00,5697600,8223838967.00,100,1438.99,200,1438.50,0,0,0,0,0,0,'
            '100,1439.00,0,0,0,0,0,0,0,0,2026-11-23,15:00:03,00,";'
        )
        with (
            patch("huohuo.market.http.read_json", side_effect=requests.ConnectionError("RemoteDisconnected")),
            patch("huohuo.market.http.read", return_value=sina_line),
        ):
            result = snapshot(scope)
        self.assertEqual("ok", result["status"])
        self.assertEqual("sina", result["source"])
        self.assertEqual("1439.00", result["values"]["price"])
        self.assertEqual("-46.75", result["values"]["change"])
        self.assertEqual("-3.1466", result["values"]["change_percent"])
        self.assertEqual("2026-11-23T07:00:03+00:00", result["data_as_of"])
        validate_quote_document(result, scope)

        tampered = {**result, "values": {**result["values"], "price": "1500.00"}}
        with self.assertRaises(Invalid):
            validate_quote_document(tampered, scope)

    def test_fund_scope_and_suspended_zero_price_in_sina_fallback(self):
        fund_scope = {"entity_id": "FUND:CN:510300", "exchange": "SSE", "operation": "quote_snapshot"}
        fund_line = (
            'var hq_str_sh510300="沪深300ETF,4.010,4.000,4.050,4.060,3.990,'
            '4.049,4.050,1000000,4050000.00,0,0,0,0,0,0,0,0,0,0,'
            '0,0,0,0,0,0,0,0,0,0,2026-11-23,14:35:00,00,";'
        )
        with (
            patch("huohuo.market.http.read_json", side_effect=TimeoutError("eastmoney timeout")),
            patch("huohuo.market.http.read", return_value=fund_line),
        ):
            fund_doc = snapshot(fund_scope)
        self.assertEqual("ok", fund_doc["status"])
        self.assertEqual("sina", fund_doc["source"])
        validate_quote_document(fund_doc, fund_scope)

        suspended_line = fund_line.replace(",4.000,4.050,", ",4.000,0.000,")
        with (
            patch("huohuo.market.http.read_json", return_value={"rc": 0, "data": {"diff": [{"f12": "510300", "f2": "-", "f18": 4.0}]}}),
            patch("huohuo.market.http.read", return_value=suspended_line),
        ):
            raw, _ = fetch_snapshot(fund_scope)
            unavailable = snapshot(fund_scope, lambda _: (raw, "https://example.invalid/quote"))
        self.assertEqual("unavailable", unavailable["status"])
        self.assertNotIn("values", unavailable)

