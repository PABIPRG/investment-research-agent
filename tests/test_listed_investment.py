"""京港投资事实。使用真名录解析、独立台账和可重开的业务库。"""
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch

from huohuo.contracts import Invalid
from huohuo.execution import Repository, Conflict, Missing
from huohuo.investment.collections import CollectionProvider
from huohuo.investment.valuation import account_view
from huohuo.mandates import Mandates
from huohuo.research_entities import security_search as search
from test_batch_stock_confirmation import exchange_rows

BEFORE = "2025-09-30T10:00:00+08:00"
AFTER = "2025-10-09T10:00:00+08:00"


class ListedInvestment(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Path(tmp.name) / "local.sqlite"
        self.restart()
        self.addCleanup(lambda: self.core.store.close())
        self.addCleanup(search.reset_cache)
        self.enterContext(patch.object(search, "suggest", return_value=[]))
        self.enterContext(patch.object(search, "load_exchange_catalog", side_effect=exchange_rows))
        self.enterContext(patch.object(search, "load_catalog", return_value=[{"code":"600519","name":"贵州茅台"}]))
        self.enterContext(patch.object(search, "load_fund_catalog", return_value=[{"基金代码":"012111","基金简称":"合成基金"}]))

    def restart(self):
        if hasattr(self, "core"):
            self.core.store.close()
        search.reset_cache()
        self.core = Mandates(Repository(self.db), "listed")
        self.inv = self.core.investment

    def choose(self, query):
        row = search.search(query)["candidates"][0]
        return dict(ticker=row["code"], name=row["name"],
                    security={k:row[k] for k in ("entity_id", "instrument_key", "identity_version")})

    def preview(self, command, **payload):
        return self.inv.preview("owner", dict(command=command, payload=payload))

    def commit(self, preview):
        return self.inv.commit("owner", dict(preview_id=preview["preview_id"], request_key=preview["preview_id"]))

    def save(self, command, **payload):
        return self.commit(self.preview(command, **payload))["facts"]

    def test_trade_code_at_execution_and_position_key_through_revisions_and_restart(self):
        picked = self.choose("830799")
        self.assertEqual(picked["ticker"], "920799")
        trade = dict(side="buy", price=10, fees=5, quantity=1000, affects_holdings=True, traded_at=BEFORE,
                     request_id="buy-830799")
        buy = self.preview("trade", **picked, **trade)
        self.assertEqual(buy["after"]["trades"][0]["ticker"], "830799")
        saved = self.commit(buy)
        self.assertEqual(self.commit(buy), saved)
        self.assertEqual(self.save("trade", **picked, **trade)["version"], 1)
        sold = self.save("trade", **picked, side="sell", price=12, fees=3, quantity=400, traded_at=AFTER,
                         affects_holdings=True, request_id="sell-920799")
        self.assertEqual([(x["ticker"], x["cost_price"], x["quantity"]) for x in sold["holdings"]],
                         [("920799", 10.005, 600)])
        self.assertEqual([x["instrument_key"] for x in sold["trades"]], ["BSE:830799", "BSE:920799"])
        self.assertEqual({x["entity_id"] for x in sold["trades"]}, {"SEC:CN:A:920799"})
        self.restart()
        self.assertEqual(self.inv.read("owner")["trades"], sold["trades"])
        change = dict(trade_request_id="sell-920799", affects_holdings=True, reason="修正本次成交")
        amended = self.save("revision", **change, operation="amend", revision_id="rev-quantity", quantity=300)
        self.assertEqual(amended["holdings"][0]["quantity"], 700)
        voided = self.save("revision", **change, operation="void", revision_id="rev-void")
        self.assertEqual(voided["holdings"][0]["quantity"], 1000)
        self.assertEqual(voided["holdings"][0]["cost_price"], 10.005)
        self.assertEqual(self.inv.snapshot("owner", 2)["holdings"][0]["quantity"], 600)
        self.assertEqual(self.inv.read("elsewhere")["holdings"], [])
        self.assertEqual(CollectionProvider(self.inv, "owner").get_collection("holdings").filter_definition["closed_ids"], [])
        self.assertEqual(self.inv.read("owner")["version"], 4)

    def test_new_920_stock_does_not_invent_an_old_code_or_grant_manual_entry(self):
        q = self.choose("万达轴承")
        trade = dict(side="buy", quantity=20, price=2, fees=0, traded_at=BEFORE, request_id="unmapped-original")
        facts = self.save("trade", **trade, **q)
        self.assertEqual(facts["trades"][0]["instrument_key"], "BSE:920002")
        self.assertEqual(facts["trades"][0]["currency"], "CNY")
        with self.assertRaises(Invalid):
            self.preview("trade", **trade, ticker="920982", name="锦波生物")
        with self.assertRaises((Invalid, Conflict)):
            self.preview("trade", **trade, **{**q, "ticker":"920982"})

    def test_revision_history_uses_the_trade_id_to_preserve_original_and_position_codes(self):
        self.save("trade", **self.choose("830799"), side="buy", quantity=100, price=10, fees=1,
                  traded_at=BEFORE, request_id="historic-buy")
        args = dict(trade_request_id="historic-buy", operation="amend", reason="修正买入数量",
                    affects_holdings=True)
        self.save("revision", **args, revision_id="historic-amend", quantity=200)
        self.restart()
        facts = self.inv.read("owner")
        original = facts["revisions"][0]["previous"]
        self.assertEqual(original["ticker"], "830799")
        self.assertEqual(original["position_ticker"], "920799")
        self.assertEqual(original["exchange"], "BSE")
        self.assertEqual(original["quantity"], 100)
        self.assertEqual(facts["holdings"][0]["quantity"], 200)
        with self.assertRaises(Invalid):
            self.preview("revision", **args, revision_id="move-after-switch", traded_at=AFTER)
        self.assertEqual(self.inv.snapshot("owner", 2)["revisions"], facts["revisions"])

    def test_old_code_sale_uses_position_key_without_requesting_a_mainland_price(self):
        picked = self.choose("830799")
        self.save("trade", **picked, side="buy", quantity=100, price=11, fees=1,
                  traded_at="2025-09-29T10:00:00+08:00", request_id="original")
        facts = self.save("trade", **picked, side="sell", quantity=100, price=12, fees=1,
                          traded_at=BEFORE, request_id="closed-out")
        self.assertEqual(facts["holdings"], [])
        market = Mock()
        view = account_view(facts, market, now=datetime.fromisoformat(BEFORE))
        market.query.assert_not_called()
        self.assertEqual(view["missing_codes"], ["920799"])
        self.assertIsNone(view["daily_pnl"]["value"])

    def test_new_writes_use_the_selected_name_and_fresh_directory_evidence(self):
        for code in ("920185", "00700"):
            picked = self.choose(code)
            with self.subTest(code=code), self.assertRaises(Invalid):
                self.preview("watchlist", **{**picked, "name": "中国平安"}, reason="跟踪", remove=False)
        picked = self.choose("920185")
        detail = dict(side="buy", quantity=100, price=10, fees=0, traded_at=AFTER, request_id="first-buy")
        initial = self.save("trade", **picked, **detail)
        original = initial["holdings"][0]["source_evidence"]
        self.restart()
        selected = self.choose("920185")
        replay = self.save("trade", **selected, **detail)
        self.assertEqual(replay["version"], 1)
        current = search.cached_name("920185")["source_evidence"]
        self.assertNotEqual(original, current)
        bought = self.save("trade", **selected, **{**detail, "request_id": "second-buy"})
        self.assertEqual(bought["holdings"][0]["source_evidence"], current)
        self.assertEqual(self.inv.snapshot("owner", 1)["holdings"][0]["source_evidence"], original)

    def test_global_position_alerts_and_existing_quotes_are_isolated(self):
        self.save("holding", ticker="600519", name="贵州茅台", cost_price=10, quantity=100, effective_at=BEFORE, reason="期初")
        config = dict(take_profit=dict(enabled=True, mode="percent", value=.12),
                      stop_loss=dict(enabled=True, mode="percent", value=.06),
                      effective_at=None, expires_at=None, monitoring_disabled=False)
        self.save("position_risk", operation="global", config=config)
        def ids():
            return set(r[0] for r in self.core.store._connect().execute("SELECT mandate_id FROM mandates"))
        old = ids()
        self.assertEqual(len(old), 2)
        p = self.preview("holding", **self.choose("贝特瑞"), cost_price=20, quantity=100, effective_at=AFTER, reason="期初")
        self.assertIn("暂不支持自动价格提醒", str(p["impact"]))
        self.commit(p)
        self.assertEqual(ids(), old)
        self.restart()
        self.core.position_risk.refresh()
        self.assertEqual(ids(), old)
        facts = self.inv.read("owner")
        plan = next(p for p in facts["position_risk"]["plans"] if p["ticker"] == "920185")
        self.assertEqual(plan["status"], "unsupported")
        self.assertFalse(plan["targets"])
        class Market:
            calls = []
            def query(self, request):
                self.calls.append(request["codes"])
                return {"status":"error"}
        result = account_view(facts, Market())
        self.assertEqual(Market.calls, [["600519"]])
        self.assertIn("920185", result["coverage"]["missing_codes"])
        self.assertIsNone(result["market_value"]["value"])

    def test_watchlist_requires_fresh_matching_identity_at_commit_but_removal_is_local(self):
        stock = self.choose("锦波生物")
        args = {**stock, "reason":"关注", "remove":False}
        proposal = self.preview("watchlist", **args)
        search.reset_cache()
        with self.assertRaises((Conflict, Invalid)):
            self.commit(proposal)
        self.assertEqual(self.inv.read("owner")["version"], 0)
        self.save("watchlist", **self.choose("920982"), reason="关注", remove=False)
        self.restart()
        self.assertEqual(self.inv.read("owner")["watchlist"][0]["exchange"], "BSE")
        deleted = self.save("watchlist", ticker="920982", name="锦波生物", reason="", remove=True)
        self.assertEqual(deleted["watchlist"], [])

    def test_local_clear_keeps_historical_trade_watch_and_snapshot_without_directory(self):
        stock = self.choose("830799")
        self.save("trade", **stock, side="buy", price=10, fees=5, quantity=1000,
                  traded_at=BEFORE, request_id="original-buy")
        before = self.save("watchlist", **stock, remove=False, reason="继续关注")
        self.restart()
        with patch.object(search, "load_exchange_catalog", side_effect=TimeoutError) as upstream, \
             patch.object(search, "cached_name", side_effect=AssertionError("不依赖名录缓存")):
            proposal = self.preview("holding", **stock, quantity=0, cost_price=None,
                                    effective_at=AFTER, reason="核对券商余额")
            self.assertIn("不新增卖出成交", proposal["impact"]["local_clear_notice"])
            self.assertEqual(proposal["after"]["holdings"], [])
            self.assertEqual(self.inv.read("owner")["holdings"], before["holdings"])
            self.restart()
            pid = proposal["preview_id"]
            checked = self.inv.inspect_preview("owner", pid)
            self.assertEqual(checked["impact"]["local_clear_notice"], proposal["impact"]["local_clear_notice"])
            with self.assertRaises(Missing):
                self.inv.commit("other", dict(preview_id=pid, request_key=pid))
            receipt = self.commit(proposal)
            self.restart()
            self.assertEqual(self.commit(proposal), receipt)
            after = self.inv.read("owner")
            upstream.assert_not_called()
        self.assertEqual(after["version"], before["version"] + 1)
        self.assertEqual(after["holdings"], [])
        self.assertEqual(after["holdings_status"], "recorded")
        self.assertEqual(after["trades"], before["trades"])
        self.assertEqual(after["trades"][0]["ticker"], "830799")
        self.assertEqual(after["watchlist"], before["watchlist"])
        self.assertEqual(len(after["corrections"]), 1)
        correction = after["corrections"][0]
        self.assertEqual((correction["before"]["quantity"], correction["after"], correction["reason"]),
                         (1000, None, "核对券商余额"))
        self.assertEqual(self.inv.snapshot("owner", before["version"])["holdings"], before["holdings"])
        self.assertEqual(account_view(after, Mock())["holding_cost"]["value"], 0)

    def test_local_clear_uses_only_the_code_for_a_verified_trade_recorded_without_name(self):
        stock = self.choose("920185")
        del stock["name"]
        self.save("trade", **stock, side="buy", price=10, fees=0, quantity=10,
                  traded_at=AFTER, request_id="nameless-buy")
        self.restart()
        detail = dict(**stock, quantity=0, cost_price=None, effective_at=AFTER, reason="账户校正")
        with self.assertRaises(Invalid):
            self.preview("holding", **detail, name="临时联想名称")
        after = self.save("holding", **detail, name=stock["ticker"])
        self.assertEqual(after["holdings"], [])
        self.assertNotIn("name", after["trades"][0])

    def test_local_clear_is_bound_to_existing_verified_position_and_exact_reference(self):
        stock = self.choose("920185")
        clear = dict(**stock, quantity=0, cost_price=None, effective_at=AFTER, reason="账户校正")
        with self.assertRaises((Invalid, Conflict)):
            self.preview("holding", **clear)
        self.save("watchlist", **stock, remove=False, reason="")
        with self.assertRaises((Invalid, Conflict)):
            self.preview("holding", **clear)
        self.save("holding", **{**clear, "quantity": 100})
        self.restart()
        ref = stock["security"]
        for override in ({"ticker":"835185"}, {"name":"艾融软件"}, {"security":None},
                         {"security":{**ref, "identity_version":"expired"}},
                         {"security":{**ref, "instrument_key":"BSE:920799"}},
                         {"security":{**ref, "entity_id":"SEC:CN:A:920799"}},
                         {"security":{**ref, "extra":True}}, {"reason":""},
                         *({"quantity":q} for q in (False, None, "", "0", -1, .01, 50, 100, 101))):
            with self.subTest(change=override), self.assertRaises((Invalid, Conflict)):
                self.preview("holding", **{**clear, **override})
        with self.assertRaises((Invalid, Conflict)):
            self.inv.preview("other", dict(command="holding", payload=clear))
        for side in ("buy", "sell"):
            with self.assertRaises((Invalid, Conflict)):
                self.preview("trade", **stock, side=side, price=10, fees=0, quantity=100,
                             traded_at=AFTER, request_id="new-trade")
        self.assertEqual(self.inv.read("owner")["version"], 2)
        proposal = self.preview("holding", **clear)
        self.assertIsNone(proposal["impact"]["correction"]["before"]["cost_price"])
        self.commit(proposal)
        with self.assertRaises((Invalid, Conflict)):
            self.preview("holding", **clear)

    def test_local_clear_rechecks_identity_and_fact_version_before_commit(self):
        stock = self.choose("920185")
        detail = dict(**stock, quantity=100, cost_price=20, effective_at=AFTER, reason="期初")
        self.save("holding", **detail)
        clear = {**detail, "quantity":0, "reason":"账面校正"}
        proposal = self.preview("holding", **clear)
        self.restart()
        _, document, _ = self.inv._load("owner")
        document["security_bindings"]["920185"]["attributes"]["issuer_id"] = "changed"
        with patch.object(self.inv, "_load", return_value=(1, document, None)):
            with self.assertRaises((Invalid, Conflict)):
                self.preview("holding", **clear)
            with self.assertRaises((Invalid, Conflict)):
                self.commit(proposal)
        self.save("holding", **{**detail, **self.choose("920185"), "quantity":120})
        with self.assertRaises(Conflict):
            self.inv.inspect_preview("owner", proposal["preview_id"])
        with self.assertRaises(Conflict):
            self.commit(proposal)
        self.assertEqual(self.inv.read("owner")["holdings"][0]["quantity"], 120)

    def test_hk_counter_watchlist_is_not_a_trade_or_a_mainland_price_target(self):
        for code in ("01211", "81211", "00700"):
            selection = self.choose(code)
            self.save("watchlist", **selection, reason="观察", remove=False)
            with self.assertRaises(Invalid):
                self.preview("holding", **selection, quantity=100, cost_price=2, effective_at=AFTER, reason="期初")
            with self.assertRaises(Invalid):
                self.preview("trade", **selection, side="buy", price=2, quantity=1, fees=0, traded_at=AFTER,
                             request_id="no-hk-order")
        self.restart()
        facts = self.inv.read("owner")
        self.assertEqual([(x["ticker"], x["currency"]) for x in facts["watchlist"]],
                         [("01211","HKD"), ("81211","CNY"), ("00700","HKD")])
        self.assertEqual(facts["watchlist"][0]["security_id"], facts["watchlist"][1]["security_id"])
        self.assertEqual(len({x["instrument_key"] for x in facts["watchlist"]}), 3)
        self.assertEqual(facts["holdings"], [])
        self.assertEqual(self.core.list("owner")["items"], [])

    def test_global_settings_after_a_beijing_holding_skip_only_the_unsupported_market(self):
        config=dict(take_profit=dict(enabled=True,mode="percent",value=.1),
                    stop_loss=dict(enabled=False,mode="percent",value=.06),
                    effective_at=None,expires_at=None,monitoring_disabled=False)
        self.save("holding", **self.choose("920185"), quantity=50, cost_price=12, effective_at=AFTER,reason="期初")
        self.save("holding", ticker="600519",name="贵州茅台", quantity=10, cost_price=20, effective_at=AFTER,reason="期初")
        p=self.preview("position_risk",operation="global",config=config)
        plans={r["ticker"]:r for r in p["impact"]["plans"]}
        self.assertEqual(plans["920185"]["status"],"unsupported")
        self.assertFalse(plans["920185"]["targets"])
        self.assertIn("北交所",p["notice"])
        self.assertTrue(plans["600519"]["targets"])
        self.commit(p)
        self.restart()
        self.core.position_risk.refresh()
        self.assertEqual(self.core.store._connect().execute("SELECT COUNT(*) FROM mandates").fetchone()[0],1)
        with self.assertRaises(Invalid):
            self.preview("position_risk",operation="rearm",ticker="920185",kind="take_profit")

    def test_interrupted_commit_preserves_prior_snapshot_and_can_resume_without_double_booking(self):
        old=self.save("holding",ticker="600519",name="贵州茅台",quantity=100,cost_price=None,
                      effective_at=BEFORE,reason="原有未核实的成本")
        before=self.inv.snapshot("owner",1)
        self.assertIsNone(old["holdings"][0]["cost_price"])
        self.assertEqual(old["holdings"][0]["identity_status"],"format_valid")
        args=dict(side="buy",quantity=10,price=2,fees=1,traded_at=BEFORE,request_id="resume-old")
        proposal=self.preview("trade",**self.choose("830799"),**args)
        with patch.object(self.core.position_risk,"reconcile",side_effect=RuntimeError("interrupt")),self.assertRaises(RuntimeError):
            self.commit(proposal)
        self.restart()
        self.assertEqual(self.inv.read("owner")["version"],1)
        self.assertEqual(self.inv.snapshot("owner",1),before)
        self.assertEqual(self.inv.read("owner")["trades"],[])
        self.choose("920799")
        saved=self.commit(proposal)
        self.assertEqual(saved["facts"]["version"],2)
        self.restart()
        self.assertEqual(self.commit(proposal),saved)
        self.assertEqual(self.inv.read("owner")["trades"][0]["ticker"],"830799")
        self.assertEqual(self.inv.snapshot("owner",1),before)
        self.assertIsNone(self.inv.read("owner")["holdings"][0]["cost_price"])
        for table in ("investment_outbox","investment_versions","investment_receipts"):
            self.assertEqual(self.core.store._connect().execute("SELECT COUNT(*) FROM "+table).fetchone()[0],2,table)
