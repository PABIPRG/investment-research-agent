"""Integrated market hours, identity and source agreement checks on the real business API."""
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from test_agreed_execution import CheckFixture
from test_index_alerts import CASES, RULE


class ApprovedIndexTests(CheckFixture):
    def setUp(self):
        super().setUp()
        self.session.stop()
        self.at(10, 0)
        self.reads = []
        self.provider._quote_reader = self.index_reader
        self.price = 3490
        self.scope = self.code = None

    def at(self, hour, minute, second=0):
        self.now = datetime(2026, 12, 24, hour, minute, second, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp()
        self.service.repo.clock = lambda: self.now
        self.service.market.now = lambda: datetime.fromtimestamp(self.now, timezone.utc).isoformat()
        self.stamp = datetime.fromtimestamp(self.now, timezone.utc).isoformat()

    def index_reader(self, codes, *, indices):
        self.reads.append((indices, codes))
        return [dict(code=self.code, name="合成指数", source="sina", index_id=self.scope["entity_id"],
                     source_symbol=("sh" if self.scope["exchange"] == "SSE" else "sz") + self.code,
                     price=self.price, time_known=True, units={"price":"point"}, as_of=self.stamp)]

    def bind_index(self, route=CASES[0]):
        name, eid, exchange, self.code = route
        self.scope = dict(entity_id=eid, exchange=exchange, operation="market_quote")
        entities = self.core.entities
        snapshot = entities.resolve("owner","index-chat",name)
        subject = next(m for m in snapshot["mentions"] if eid in m["candidate_entity_ids"])
        confirmed = entities.confirm("owner","index-chat",snapshot["snapshot_id"],snapshot["version"],
                                      {subject["mention_id"]:eid}, "answer")["confirmations"][0]
        view = self.core.create("owner",dict(session_id="index-chat",confirmation_id=confirmed["confirmation_id"],
                  scope=self.scope,goal=name+"低于约定点位提醒",contact_note="到点提醒",request_key="index-monitor",
                  source_message_ref="turn:index",contact_rule=RULE))
        mid = view["mandate"]["mandate_id"]
        self.assertEqual([n["key"] for n in self.target(mid)["needs"]],
                         ["CN/quote_snapshot/index/none","CN/trading_calendar/a_share/none"])
        self.bind(mid,self.a)
        return mid

    def test_index_routes_through_bound_feed_and_rechecks_calendar(self):
        mid = self.bind_index()
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.reads,[(True,["000001"])])
        self.complete(self.claim())
        view = self.core.get("owner",mid)
        self.assertEqual(len(view["notifications"]),1,view["decisions"])
        self.assertEqual(view["monitoring"]["state"], "open")
        self.assertIsNone(self.claim())
        self.at(12, 0)
        self.assertFalse(self.discover()["checked"])
        self.assertEqual(len(self.reads),1)
        self.assertEqual(self.core.get("owner",mid)["monitoring"]["state"],"waiting_open")
        self.at(13, 5)
        with patch.object(self.provider,"_calendar_factory",side_effect=ValueError("unavailable")):
            self.assertEqual(self.discover()["status"],"calendar_unavailable")
        self.assertEqual(self.core.get("owner",mid)["monitoring"]["state"],"calendar_unavailable")
        self.assertEqual(len(self.reads),1)
        self.assertIsNone(self.claim())

    def test_index_rejects_same_number_stock_and_ambiguous_timestamps(self):
        mid = self.bind_index()
        with patch.object(self.provider, "_quote_reader", return_value=self.reader(["000001"],False)):
            self.assertEqual(self.discover()["status"],"unavailable")
        self.assertIsNone(self.claim())
        self.at(10, 1)
        self.assertTrue(self.discover()["changed"])
        stamp = self.stamp
        self.at(10, 2)
        self.stamp = stamp
        self.price = 3510
        self.assertEqual(self.discover()["status"],"conflict")
        self.assertIsNone(self.claim())
        self.assertFalse(self.core.get("owner",mid)["notifications"])
        self.at(10, 3)
        self.assertTrue(self.discover()["changed"])
        self.complete(self.claim())
        self.assertFalse(self.core.get("owner",mid)["notifications"])

    def test_index_requires_authorized_trading_day_for_its_own_mandate(self):
        mid = self.bind_index(CASES[-1])
        def holiday():
            return SimpleNamespace(refresh=lambda:{"trading_days":["2026-12-23","2026-12-25"]})
        with patch.object(self.provider,"_calendar_factory",side_effect=holiday):
            self.assertEqual(self.discover()["status"],"idle")
        self.assertFalse(self.reads)
        self.assertEqual(self.core.get("owner",mid)["monitoring"]["state"],"waiting_open")
        self.at(10, 1)
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.reads,[(True,["000300"])])
        self.complete(self.claim())

    def test_only_a_current_check_for_this_index_can_authorize_delivery(self):
        from huohuo.notifications.market_gate import current_for_delivery
        from huohuo.research_partner.market_freshness import fresh_for_contact
        mid = self.bind_index()
        self.assertTrue(self.discover()["changed"])
        self.complete(self.claim())
        note, = self.core.get("owner",mid)["notifications"]
        self.assertTrue(current_for_delivery(self.core, note["decision_id"]))
        document = json.loads(self.db.execute("SELECT document FROM source_versions").fetchone()[0])
        closed = SimpleNamespace(is_trading_day=lambda _: False)
        self.assertFalse(fresh_for_contact(document,self.scope,self.now,closed))
        self.at(10, 1)
        self.assertFalse(current_for_delivery(self.core, note["decision_id"]))
        self.assertFalse(self.discover()["changed"])
        self.assertTrue(current_for_delivery(self.core, note["decision_id"]))

    def test_an_outage_cannot_clear_an_unresolved_conflicting_timestamp(self):
        self.bind_index()
        self.assertTrue(self.discover()["changed"])
        stamp = self.stamp
        self.at(10, 1)
        self.stamp, self.price = stamp, 3520
        self.assertEqual(self.discover()["status"],"conflict")
        self.at(10, 2)
        with patch.object(self.provider,"_quote_reader",return_value=[]):
            self.assertEqual(self.discover()["status"],"unavailable")
        self.at(10, 3)
        self.stamp, self.price = stamp, 3490
        self.assertEqual(self.discover()["status"],"conflict")
        self.assertIsNone(self.claim())
        self.at(10, 4)
        self.price = 3510
        self.assertTrue(self.discover()["changed"])
        self.complete(self.claim())

    def test_price_claim_across_lunch_uses_a_fresh_reading_once(self):
        self.at(11, 29, 59)
        mid = self.bind_index()
        self.assertTrue(self.discover()["changed"])
        job = self.claim()
        self.at(11, 30)
        status, result = self.call("/worker/attempts/"+job["attempt_id"]+"/price-run", {},
                                   "worker-secret",{"X-Attempt-Token":job["lease_token"]})
        self.assertEqual((status, result.get("status")),(200,"queued"),result)
        self.assertIsNone(self.claim())
        self.assertFalse(self.core.get("owner",mid)["notifications"])
        self.at(13, 0)
        self.assertTrue(self.discover()["changed"])
        self.complete(self.claim())
        self.assertEqual(len(self.reads),2)
        self.assertEqual(len(self.core.get("owner",mid)["notifications"]),1)
