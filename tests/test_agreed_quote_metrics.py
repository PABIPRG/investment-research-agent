"""Bound market-quote conditions must use the admitted observation, without a model."""
from datetime import datetime
import json
from unittest.mock import patch

from huohuo.execution import digest
from huohuo.market import quotes
from huohuo.market.contracts import CN, UNITS
from test_agreed_execution import CheckFixture
from test_market_integration import SCOPE


def numeric(metric, operator, threshold):
    return dict(type="numeric", metric=metric, operator=operator, threshold=threshold)


CHANGE = dict(type="any", conditions=[numeric("pct_change", ">", 1), numeric("pct_change", "<", -3)])


class AgreedQuoteMetrics(CheckFixture):
    def monitor(self, condition=CHANGE):
        mid = self.create("按行情指标提醒", rule=dict(mode="condition", condition=condition, cooldown_minutes=0))
        self.bind(mid, self.a)
        return mid

    def evaluate(self, mid, expected):
        job = self.claim()
        self.assertTrue(job)
        status, result = self.call("/worker/attempts/" + job["attempt_id"] + "/program-run", {},
                                    "worker-secret", {"X-Attempt-Token":job["lease_token"]})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["status"], "succeeded", result)
        self.core.tick()
        view = self.core.get("owner", mid)
        self.assertEqual(view["decisions"][0]["condition_result"], expected, view["decisions"][0])
        return view

    def observe(self, **values):
        def reader(*args, **kwargs):
            return [dict(row, **values) for row in self.reader(*args, **kwargs)]
        self.provider._quote_reader = reader
        return self.discover(100)["changed"]

    def test_sina_percent_boundaries_and_reentry(self):
        mid = self.monitor()
        self.provider._quote_reader = quotes.sina
        for price, expected, sent in ((101, "unmet", 0), (102, "met", 1), (103, "met", 1),
                                      (97, "unmet", 1), (96, "met", 2)):
            with self.subTest(price=price):
                stamp = datetime.now(CN).strftime("%Y-%m-%d %H:%M:%S")
                fields = ["合成", "100", "100", str(price)] + ["0"] * 26 + stamp.split()
                with patch.object(quotes, "read", return_value='var hq_str_sh600519="' + ",".join(fields) + '";'):
                    self.assertTrue(self.discover(price)["changed"])
                    view = self.evaluate(mid, expected)
                self.assertEqual(len(view["notifications"]), sent)
        self.assertEqual(self.calls, [self.a] * 5)

    def test_same_price_uses_only_relevant_changes_and_records_their_provenance(self):
        mid = self.monitor()
        self.assertTrue(self.observe(pct_change=0, turnover=7))
        self.assertFalse(self.observe(pct_change=0, turnover=8))
        self.assertTrue(self.observe(pct_change=2.0408, previous_close=98, turnover=8))
        view = self.evaluate(mid, "met")
        for table in ("source_versions", "evidence"):
            raw = self.db.execute("SELECT document FROM " + table + " ORDER BY rowid DESC LIMIT 1").fetchone()[0]
            doc = json.loads(raw)
            self.assertNotIn("raw", doc)
            row = doc["values"]["items"][0]
            self.assertEqual(row["units"], {k:UNITS[k] for k in ("price","previous_close","pct_change")})
            self.assertEqual((row["price"], row["previous_close"], row["pct_change"]), (100, 98, 2.0408))
            self.assertNotIn("turnover", row)
            self.assertNotIn("private_field", row)
        decision = ("decision", view["decisions"][0]["decision_id"])
        affected = self.store.source_gateway.ledger.affected
        for field in ("price", "previous_close", "pct_change"):
            self.assertIn(decision, affected("owner", self.a, [field], symbol="600519"))
        self.assertNotIn(decision, affected("owner", self.a, ["turnover"], symbol="600519"))
        # Even when rounded percentages agree, a corrected close changes the evidence.
        self.assertTrue(self.observe(previous_close=98.00001, pct_change=2.0408))
        self.assertFalse(self.observe(previous_close=98.00001, pct_change=2.0408))

    def test_missing_or_wrong_unit_stays_unknown_then_recovers_at_same_price(self):
        mid = self.monitor()
        self.assertTrue(self.observe(previous_close=98))
        self.assertFalse(self.evaluate(mid, "unknown")["notifications"])
        self.assertFalse(self.observe(previous_close=98, pct_change=2.0408, units=dict(UNITS, pct_change="ratio")))
        self.assertTrue(self.observe(previous_close=98, pct_change=2.0408))
        self.assertEqual(len(self.evaluate(mid, "met")["notifications"]), 1)

    def test_existing_price_only_observation_recovers_without_rebinding_or_rewriting_history(self):
        mid = self.monitor()
        # This has the same compact document and version as a pre-fix price-only observation.
        self.assertTrue(self.observe(previous_close=None))
        old = self.evaluate(mid, "unknown")["decisions"][0]
        event, raw, version = self.db.execute("SELECT event_id, document, version FROM source_versions").fetchone()
        self.assertEqual(version, digest([SCOPE, 100.0, UNITS["price"]]))
        self.restart()
        self.assertEqual(self.target(mid)["status"], "ready")
        self.assertTrue(self.observe(previous_close=98, pct_change=2.0408))
        view = self.evaluate(mid, "met")
        self.assertEqual(len(view["notifications"]), 1)
        self.assertEqual(view["decisions"][1], old)
        self.assertEqual(self.db.execute("SELECT document FROM source_versions WHERE event_id=?", (event,)).fetchone()[0], raw)

    def test_nested_rules_retain_only_their_numeric_inputs(self):
        mid = self.monitor(dict(type="all", conditions=[numeric("amount_yi", ">", 1),
                           dict(type="any", conditions=[numeric("turnover", ">", 4),
                                                         numeric("volume_ratio", ">", 2)])]))
        self.assertTrue(self.observe(amount_yi=3, turnover=2, volume_ratio=1, pct_change=0))
        self.evaluate(mid, "unmet")
        self.assertFalse(self.observe(amount_yi=3, turnover=2, volume_ratio=1, pct_change=2, previous_close=98))
        self.assertTrue(self.observe(amount_yi=3, turnover=2, volume_ratio=3))
        self.evaluate(mid, "met")
        doc = json.loads(self.db.execute("SELECT document FROM evidence LIMIT 1").fetchone()[0])
        self.assertEqual(doc["values"]["items"][0]["units"],
                         {k:UNITS[k] for k in ("price", "amount_yi", "turnover", "volume_ratio")})

    def test_price_only_maintains_legacy_digest_and_compact_evidence(self):
        self.monitor(numeric("price", "<", 98))
        self.assertTrue(self.observe(pct_change=0, volume_ratio=2))
        self.complete(self.claim())
        self.assertFalse(self.observe(previous_close=98, pct_change=2.0408, volume_ratio=3))
        raw, version = self.db.execute("SELECT document, version FROM source_versions").fetchone()
        row = json.loads(raw)["values"]["items"][0]
        self.assertEqual(row["units"], {"price":UNITS["price"]})
        self.assertFalse({"previous_close","pct_change","volume_ratio"}.intersection(row))
        self.assertEqual(version, digest([SCOPE, 100.0, UNITS["price"]]))
