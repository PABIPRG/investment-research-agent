"""Live product wiring with controlled quotes, no broker or external requests."""
import json
from datetime import datetime, timezone
from unittest.mock import Mock

from huohuo.contracts import Invalid, canonical
from huohuo.data_plane import DataGateway, SinaTencentProvider, DataResponse
from huohuo.execution import Conflict
from huohuo.investment.service import Investment
from huohuo.market.quotes import exchange_metadata
from huohuo.market.service import MarketData
from test_source_connections import SourceCase


class SourceMarketTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.calls = []
        def quotes(codes, indices):
            self.calls.append(codes)
            now = datetime.now(timezone.utc).isoformat()
            return [{**exchange_metadata(code, "SSE"),"source":"sina","code":code,"price":10.0,
                     "as_of":now,"previous_close":8,"units":{"price":"CNY/share","previous_close":"CNY/share"},
                     "internal":"must-not-persist"} for code in codes]
        self.quotes = quotes
        self.reg.register(SinaTencentProvider(quote_reader=quotes))
        self.old = Mock(side_effect=AssertionError("old transport used"))
        self.gateway = DataGateway(self.reg)
        self.market = MarketData(provider=self.old,gateway=self.gateway,principal="local")
        self.inv = Investment(self.store)
        self.facts = dict(version=5,holdings_status="recorded",watchlist=[],trades=[],holdings=[
            {"ticker":"600519","quantity":10,"cost_price":7,"position_time":"2020-01-02T08:02:00Z"}])
        self.inv.read = Mock(side_effect=lambda _:self.facts.copy())

    def test_ten_views_no_formal_records_and_single_explicit_save_with_provenance(self):
        self.change("sina_tencent","scope",scope={"rights":{"derived":"allow","evidence":"allow"}})
        for _ in range(10):
            result = self.inv.account("local",self.market)
            self.assertEqual(result["market_value"]["value"],100.0)
            source = result["sources"][0]
            self.assertEqual(source["connection_id"],"sina_tencent")
            self.assertEqual(source["instrument_key"],"SSE:600519")
            self.assertTrue(source["quote_as_of"])
            self.assertEqual(result["position_quotes"]["600519"], {
                "price":10.0,"change_percent":25.0,"value":100.0,"weight_percent":100.0,
                "profit":30.0,"profit_percent":42.86})
        self.assertEqual(len(self.calls),10)
        self.assertEqual(self.db.execute("select count(*) from investment_valuations").fetchone()[0],0)
        args = {"request_id":"save-valuation","ticket":result["save_ticket"]}
        self.assertEqual(result["sources"][0]["price"], 10)
        summary = json.loads(args["ticket"]["payload"])["summary"]
        self.assertFalse({"price","pct_change"} & summary["sources"][0].keys())
        self.assertEqual(summary["sources"][0]["source_revision"],source["source_revision"])
        saved = self.inv.save_valuation("local",self.market,args)
        self.assertEqual(saved,self.inv.save_valuation("local",self.market,args))
        self.assertEqual(self.db.execute("select count(*) from investment_valuations").fetchone()[0],1)
        self.assertNotIn("position_quotes",str(list(self.db.iterdump())))
        self.assertEqual(len(self.calls),10)
        self.assertTrue(self.gateway.ledger.affected("local","sina_tencent",["price"]))
        self.assertFalse(self.market._cache)
        self.assertNotIn("must-not-persist",str(list(self.db.iterdump())))
        self.old.assert_not_called()

    def test_browser_roundtrip_does_not_change_a_signed_valuation(self):
        self.change("sina_tencent","scope",scope={"rights":{"derived":"allow","evidence":"allow"}})
        ticket = self.inv.account("local",self.market)["save_ticket"]
        # A JSON number such as 100.0 goes through JSON.stringify as 100 in the bridge.
        back = json.loads(canonical(ticket), parse_float=lambda n: int(float(n)) if float(n).is_integer() else float(n))
        saved = self.inv.save_valuation("local",self.market,{"request_id":"browser","ticket":back})
        self.assertEqual(saved,self.inv.save_valuation("local",self.market,{"request_id":"browser","ticket":ticket}))

    def test_stale_valuation_changed_holdings_no_save_and_chat_restriction(self):
        view = self.inv.account("local",self.market)
        self.assertNotIn("save_ticket",view)
        self.change("sina_tencent","scope",scope={"rights":{"derived":"allow","evidence":"allow"}})
        view = self.inv.account("local",self.market)
        ticket = view["save_ticket"]
        with self.assertRaises(Invalid):
            self.inv.save_valuation("local",self.market,dict(request_id="tampered",ticket={**ticket,"version":77}))
        self.facts["version"] += 1
        with self.assertRaises(Conflict):
            self.inv.save_valuation("local",self.market,dict(request_id="stale",ticket=ticket))
        self.facts["version"] -= 1
        self.change("sina_tencent","pause",enabled=False)
        with self.assertRaises(Invalid):
            self.inv.save_valuation("local",self.market,dict(request_id="late",ticket=ticket))
        self.assertEqual(self.db.execute("select count(*) from investment_valuations").fetchone()[0],0)
        self.assertIsNone(self.inv.account("local",self.market)["market_value"]["value"])
        self.assertEqual(len(self.calls),2)

    def test_chat_account_records_a_reference_and_no_quote_detail_for_report_checks(self):
        self.change("sina_tencent","allow-account-chat",
                    scope={"rights":dict.fromkeys(["model","session","evidence"],"allow")})
        result = self.inv.account("local", self.market, chat="chat-account")
        self.assertEqual(result["market_value"]["value"], 100)
        self.assertNotIn("position_quotes", result)
        self.assertFalse({"price","pct_change"} & result["sources"][0].keys())
        self.assertNotIn("save_ticket", result)
        ids = self.gateway.ledger.contexts("local", "chat-account")
        self.assertEqual(len(ids),1)
        self.assertEqual(self.gateway.ledger.contexts("local", "other"),[])
        self.assertNotIn("must-not-persist", str(list(self.db.iterdump())))
        with self.assertRaises(Invalid):
            self.gateway.ledger.delivery("local","chat-account", {"version":3,"kind":"model_analysis",
                                        "columns":{},"ids":[],"contexts":ids})

    def test_failure_does_not_read_stale_quotes_or_another_transport(self):
        req = dict(operation="quotes",codes=["600519"])
        first = self.market.query(req)
        self.assertEqual(first["status"],"ok")
        self.assertNotIn("internal",first["data"]["items"][0])
        self.command("upstream","deny",upstream="sina",enabled=False,expected_revision=0)
        second = self.market.query(req)
        self.assertEqual(second["status"],"unavailable")
        self.assertNotIn("price",canonical(second))
        self.assertEqual(len(self.calls),1)
        self.old.assert_not_called()

    def test_quote_detail_respects_unknown_cost_and_incomplete_price(self):
        self.facts["holdings"][0]["cost_price"] = None
        row = self.inv.account("local",self.market)["position_quotes"]["600519"]
        self.assertIsNone(row["profit"])
        self.assertIsNone(row["profit_percent"])
        self.change("sina_tencent","pause",enabled=False)
        self.assertEqual(self.inv.account("local",self.market)["position_quotes"],{})

    def test_queue_gate_and_session_destination_before_network(self):
        for rights in ({"query":"allow","local":"allow"},
                       {"model":"allow","session":"allow","evidence":"allow"}):
            self.change("sina_tencent","scope-"+str(len(rights)),scope={"rights":rights,"recipients":["local"]})
            with self.gateway.execution(actions=("model","session","evidence")):
                self.assertEqual(self.market.query(dict(operation="quotes",codes=["600519"]))["status"],"unavailable")
        self.assertFalse(self.calls)
        self.old.assert_not_called()
