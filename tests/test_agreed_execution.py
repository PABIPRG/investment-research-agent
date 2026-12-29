"""Continuous checks must obey the approved routes all the way to delivery."""
from datetime import datetime, timezone
from unittest.mock import patch
from threading import Thread

from huohuo.data_plane import ProviderUnavailableError, SinaTencentProvider
from huohuo.market.contracts import UNITS
from test_source_agreements import Agreements


class CheckFixture(Agreements):
    def setUp(self):
        super().setUp()
        self.price = 101
        self.failure = None
        self.before_reply = None
        self.calls = []
        # These cases exercise revisions and cancellation during a synthetic open session.
        # Clock and holiday edges have their own deterministic intraday tests.
        from datetime import timedelta
        from types import SimpleNamespace
        from zoneinfo import ZoneInfo
        local_day = lambda now: datetime.fromtimestamp(now, ZoneInfo("Asia/Shanghai")).date()
        self.session = patch("huohuo.research_partner.source_adapters.quote_session_date", side_effect=local_day)
        self.session.start()
        self.addCleanup(self.session.stop)
        def calendar():
            day = local_day(self.core.repo.clock())
            return SimpleNamespace(refresh=lambda: {"trading_days":[
                (day + timedelta(days=i)).isoformat() for i in (-1,0,1)]})
        provider = SinaTencentProvider(quote_reader=self.reader, calendar_factory=calendar)
        fetch = provider.fetch

        def routed(request, config):
            cid = request.connection_ids[0]
            if request.capability == "trading_calendar":
                return fetch(request, config)
            self.calls.append(cid)
            if self.before_reply:
                self.before_reply(request)
            if cid == self.a and self.failure:
                raise ProviderUnavailableError("合成来源", code=self.failure)
            return fetch(request,config)
        provider.fetch = routed
        self.registry.register(provider)
        self.provider = provider
        self.db = self.store._connect()
        self.core.notifications.save("owner",dict(expected_revision=0,enabled=True,channels=["app"],
                                                  timezone="Asia/Shanghai",quiet_hours=None))

    def restart(self):
        from huohuo.server import Service
        cfg = dict(self.service.config)
        self.service.shutdown()
        self.thread.join()
        self.service.server_close()
        self.store.close()
        self.service = Service(cfg)
        self.thread = Thread(target=self.service.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.core = self.service.mandates
        self.store = self.core.store
        self.registry = self.service.data_plane_registry
        self.catalog = self.registry.connections
        self.db = self.store._connect()
        self.registry.register(self.provider)

    def reader(self, codes, indices):
        return [{"code":code, "name":"合成", "source":"sina", "price":self.price, "currency":"CNY",
                 "previous_close":100, "time_known":True, "units":dict(UNITS),
                 "as_of":datetime.now(timezone.utc).isoformat(), "private_field":"never-save"} for code in codes]

    def discover(self, price=None):
        if price is not None:
            self.price = price
            self.db.execute("UPDATE source_checks SET checked_at=checked_at-61")
        return self.core.sources.discover()

    def claim(self):
        status, job = self.call("/worker/claim",{"worker_id":"approved-price",
            "admission_policy":"hook-model-gate-v1"},"worker-secret")
        self.assertEqual(status,200,job)
        return job

    def complete(self, job):
        self.assertTrue(job and job["price_rule"],job)
        status, result = self.call("/worker/attempts/"+job["attempt_id"]+"/price-run", {},
                                   "worker-secret",{"X-Attempt-Token":job["lease_token"]})
        self.assertEqual(status,200,result)
        self.assertEqual(result["status"],"succeeded",result)
        self.core.tick()


class Checks(CheckFixture):
    def test_timeout_only_no_default_and_one_check_per_agreement(self):
        first,second = self.create(), self.create("同一个条件，另一账户")
        self.bind(first,self.a,self.b)
        self.bind(second,self.b)
        self.command("route",market="CN",capability="quote_snapshot",mode="only",
                     connections=[self.account("新默认")],expected_revision=0)
        self.failure = "PROVIDER_TIMEOUT"
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.discover()["status"],"ok")
        self.assertFalse(self.discover()["checked"])
        self.assertEqual(self.calls,[self.a,self.b,self.b])
        self.assertEqual(self.db.execute("SELECT count(DISTINCT scope_key) FROM source_heads").fetchone()[0],2)
        self.failure = "OTHER"
        self.assertEqual(self.discover(95)["status"],"unavailable")
        self.assertEqual(self.calls[-1],self.a)
        self.update(self.a,enabled=False)
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.calls[-1],self.b)
        self.assertEqual(len(self.core.get("owner",first)["sources"]),1)
        self.assertEqual(len(self.core.get("owner",second)["sources"]),2)

    def test_quote_with_conflicting_identity_currency_or_adjustment_never_becomes_an_event(self):
        reader = self.provider._quote_reader
        mid = self.create()
        self.bind(mid,self.a)
        for patch_row in ({"instrument_key":"SZSE:600519"},{"currency":"HKD"},{"exchange":"HKEX"},
                          {"price_type":"closing_reference"},{"adjustment":"qfq"},{"unit":"份"}):
            with self.subTest(patch_row):
                self.provider._quote_reader=lambda *a,**kw:[dict(row,**patch_row) for row in reader(*a,**kw)]
                self.assertEqual(self.discover(95)["status"],"unavailable")
                self.assertFalse(self.db.execute("SELECT 1 FROM source_versions").fetchone())
                self.store.source_gateway.breaker.record_success(self.a)
                self.registry.record_health("owner",self.a,status="healthy")
        self.assertIsNone(self.claim())

    def test_rotation_with_renewed_scope_resumes_but_different_endpoint_needs_consent(self):
        from test_source_agreements import RIGHTS
        account = self.command("add",adapter_id="tushare_pro",name="自己的日历",enabled=True,
                              config={"token":"synthetic-only"},scope={"rights":RIGHTS})["connection_id"]
        mid = self.timed("按授权日历提醒",account,reminder=True)
        self.update(account,config={"token":"rotated-synthetic-only"},scope={"rights":RIGHTS},enabled=True)
        self.assertEqual(self.target(mid)["status"],"ready")
        self.update(account,config={"endpoint":"https://example.invalid/other"},scope={"rights":RIGHTS},enabled=True)
        self.assertEqual(self.target(mid)["status"],"blocked")
        preview = self.bind(mid,account,commit=False)
        self.assertNotIn("example.invalid",str(preview))
        self.assertNotIn("synthetic-only",str(preview))
        self.apply(preview)
        self.assertEqual(self.target(mid)["status"],"ready")

    def test_late_result_stop_blocks_commit_and_next_page(self):
        mid = self.create()
        self.bind(mid,self.a,self.b)

        def stop(request):
            self.update(self.a,enabled=False)
            with self.assertRaises(ProviderUnavailableError):
                request.before_request()
        self.before_reply = stop
        self.assertEqual(self.discover()["status"],"cancelled")
        self.assertEqual(self.calls,[self.a])
        self.assertEqual([row[0] for row in self.db.execute(
            "SELECT capability FROM data_source_attempts WHERE status='adopted'")], ["trading_calendar"])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM data_source_adoptions").fetchone()[0], 1)
        for table in ("source_versions","notification_queue"):
            self.assertFalse(self.db.execute(f"SELECT 1 FROM {table}").fetchone())
        self.before_reply = None
        self.update(self.a,enabled=True)
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.calls,[self.a,self.a])

    def test_accepted_trigger_cannot_be_replaced_by_a_later_supplier_value(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.assertEqual(self.discover(101)["status"],"ok")
        self.complete(self.claim())
        self.assertEqual(self.discover(95)["status"],"ok")
        self.restart()
        self.price = 101  # not received, not eligible to rewrite a decision
        self.complete(self.claim())
        self.assertEqual(self.calls,[self.a,self.a])
        self.assertIsNone(self.claim())
        view = self.core.get("owner",mid)
        self.assertEqual(len(view["notifications"]),1,view["decisions"])
        self.assertEqual([r[0] for r in self.db.execute("SELECT status FROM notification_queue")],["delivered"])
        self.restart()
        self.assertIsNone(self.claim())
        self.assertEqual(self.db.execute("SELECT count(*) FROM notification_queue WHERE status='delivered'").fetchone()[0],1)
        self.assertNotIn("never-save",str(view))
        self.assertCountEqual([row[0] for row in self.db.execute(
            "SELECT json_extract(reference_json,'$.capability') FROM data_source_uses WHERE kind='decision'")],
            ["quote_snapshot","trading_calendar"] * 2)

    def compare(self):
        mid = self.create(rule={"mode":"condition","condition":{"type":"semantic","claim":"notable_change"}})
        self.bind(mid,self.a,self.b)
        self.assertIsNone(self.claim())
        self.assertEqual(self.discover()["status"],"ok")
        self.core.tick()
        self.finish_comparison(self.claim(),"独立基准一期")
        return mid

    def finish_comparison(self,job,summary):
        self.assertIn("baseline_review",job["question"])
        attempt = job["attempt_id"]
        code,ev = self.call("/attempts/"+attempt+"/research",{},job["lease_token"])
        self.assertEqual(code,200,ev)
        body = dict(status="succeeded",execution_id=job["execution_id"],scope=job["scope"],
                    evidence_ids=[ev["evidence_id"]],summary=summary)
        status,result = self.call("/worker/attempts/"+attempt+"/finish",body,
                                  "worker-secret",{"X-Attempt-Token":job["lease_token"]})
        self.assertEqual(status,200,result)
        self.core.tick()

    def test_comparison_reverified_at_claim_and_rebuilt_before_reusing_a_revoked_account(self):
        mid = self.compare()
        self.update(self.b,enabled=False)
        self.discover(95)
        self.core.tick()
        job = self.claim()
        self.assertIn("独立基准一期",job["question"])
        self.assertNotIn("独立基准一期",self.service.repo.get("owner",job["execution_id"])["question"])
        self.update(self.a,enabled=False)
        self.core.tick()
        self.assertIsNone(self.claim())
        self.update(self.a,enabled=True)
        self.discover(94)
        self.core.tick()
        replacement = self.claim()
        self.assertTrue(replacement)
        self.assertNotIn("独立基准一期",replacement["question"])
        self.finish_comparison(replacement,"独立基准二期")
        self.assertEqual(self.core.get("owner",mid)["baseline"]["summary"],"独立基准二期")
        self.core.tick()
        new = self.claim()
        self.assertIn("独立基准二期",new["question"])
        self.assertNotIn("独立基准一期",new["question"])
        self.assertIsNone(self.claim())

    def test_new_head_revokes_previous_queued_attempt(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(101)
        self.complete(self.claim())
        self.discover(95)
        job = self.claim()
        self.assertTrue(job)
        self.discover(101)
        status, result = self.call("/worker/attempts/"+job["attempt_id"]+"/price-run", {},
                                   "worker-secret",{"X-Attempt-Token":job["lease_token"]})
        self.assertIn(status,(400,409),result)
        self.complete(self.claim())
        self.assertFalse(self.core.get("owner",mid)["notifications"])

    def test_pending_notification_revocation_and_history(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(95)
        job = self.claim()
        with patch.object(self.core.notifications,"tick"):
            self.complete(job)
        self.assertEqual(self.db.execute("SELECT status FROM notification_queue").fetchone()[0],"queued")
        self.update(self.a,enabled=False)
        self.core.notifications.tick()
        self.assertEqual(self.db.execute("SELECT status FROM notification_queue").fetchone()[0],"cancelled")
        self.assertIsNone(self.service.repo.get("owner",job["execution_id"])["result"])
        self.assertFalse(self.core.get("owner",mid)["results"][0]["structured_result"].get("price_snapshot"))

    def test_no_model_or_retention_permission_for_program_only_quote(self):
        self.update(self.a,scope={"rights":{k:"allow" for k in ("scheduled","evidence","derived","notify")}})
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(95)
        job = self.claim()
        self.assertEqual(self.call("/attempts/"+job["attempt_id"]+"/research",{},job["lease_token"])[0],400)
        self.complete(job)
        for table in ("evidence","source_versions"):
            self.assertNotIn('"raw":', self.db.execute("SELECT document FROM "+table).fetchone()[0])
        self.assertEqual(self.db.execute("SELECT status FROM notification_queue").fetchone()[0],"delivered")

    def test_repeated_observation_or_relay_change_does_not_repeat_notification(self):
        mid = self.create()
        self.bind(mid,self.a,self.b)
        self.discover(95)
        self.complete(self.claim())
        self.failure = "PROVIDER_TIMEOUT"
        self.assertFalse(self.discover(95)["changed"])
        self.assertIsNone(self.claim())
        self.assertEqual(self.db.execute("SELECT count(*) FROM notification_queue").fetchone()[0],1)

    def test_stop_restore_during_fetch_rejects_late_answer_and_wakes_only_its_owner(self):
        one,two = self.create(),self.create("不受影响的提醒")
        self.bind(one,self.a)
        self.bind(two,self.b)

        def change_during_call(req):
            if req.connection_ids[0] == self.a:
                self.update(self.a,enabled=False)
                self.update(self.a,enabled=True)
        self.before_reply = change_during_call
        self.assertEqual(self.discover()["status"],"cancelled")
        self.assertFalse(self.db.execute("SELECT 1 FROM source_checks").fetchone())
        self.before_reply = None
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.discover()["status"],"ok")
        self.assertFalse(self.discover()["checked"])
        self.update(self.a,enabled=False)
        self.update(self.a,enabled=True)
        self.assertTrue(self.discover()["checked"])
        self.assertFalse(self.discover()["checked"])
        self.assertEqual(self.calls,[self.a,self.a,self.b,self.a])

    def test_recovered_same_price_replaces_only_unusable_pending_event(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(95)
        old = self.claim()
        self.update(self.a,enabled=False)
        self.update(self.a,enabled=True)
        self.assertTrue(self.discover()["checked"])
        self.assertEqual(self.service.repo.get("owner",old["execution_id"])["status"],"cancelled")
        current = self.claim()
        self.assertNotEqual(old["execution_id"],current["execution_id"])
        self.complete(current)
        self.assertEqual([r[0] for r in self.db.execute("SELECT status FROM notification_queue")],["delivered"])
        self.update(self.a,enabled=False)
        self.update(self.a,enabled=True)
        self.assertFalse(self.discover()["changed"])
        self.assertIsNone(self.claim())
        self.assertEqual(self.db.execute("SELECT count(*) FROM notification_queue").fetchone()[0],1)

    def test_superseded_queued_work_is_cancelled_even_without_a_worker(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(101)
        self.core.tick()
        self.discover(95)
        self.core.tick()
        self.assertCountEqual([r[0] for r in self.db.execute("SELECT status FROM executions")],["cancelled","queued"])
        self.complete(self.claim())

    def test_replay_after_source_revocation_cannot_restore_price_details(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(95)
        self.complete(self.claim())
        view = self.core.get("owner",mid)
        payload = dict(expected_generation=view["generation"],expected_revision=view["mandate"]["current_revision"],
                       request_key="replay-on-revocation")
        old = self.core.command("owner",mid,"pause",payload)
        self.assertIn("price_snapshot",old["results"][0]["structured_result"])
        self.update(self.a,enabled=False)
        replay = self.core.command("owner",mid,"pause",payload)
        self.assertNotIn("price_snapshot",replay["results"][0]["structured_result"])
        for notices in (replay["notifications"],self.core.get("owner",mid)["notifications"],
                        self.core.notifications.list("owner")["items"]):
            self.assertEqual(notices[0]["status"],"delivered")
            self.assertNotIn("95.00 元",notices[0]["message_body"])
            self.assertNotIn("price=95",notices[0]["decision_detail"])
            self.assertIsNone(notices[0]["condition_result"])
        self.assertEqual(replay["generation"],old["generation"])

    def test_upstream_off_then_on_before_next_check(self):
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(101)
        self.command("upstream",upstream="sina",enabled=False,expected_revision=0)
        self.assertFalse(self.discover()["checked"])
        self.command("upstream",upstream="sina",enabled=True,expected_revision=1)
        self.price = 95
        self.assertTrue(self.discover()["checked"])
        self.complete(self.claim())

    def timed(self,name,account,*,reminder=False,trading=True):
        from datetime import timedelta
        from zoneinfo import ZoneInfo
        now = datetime.now(ZoneInfo("Asia/Shanghai")).replace(second=0,microsecond=0)
        rule = {"mode":"due_reminder" if reminder else "periodic_check","time":now.strftime("%H:%M"),
                "trading_days_only":trading}
        if not reminder:
            rule.update(condition={"type":"numeric","metric":"price","operator":"<","threshold":98})
        mid = self.create(name,rule=rule)
        if account:
            self.bind(mid,account)
        self.db.execute("UPDATE mandate_schedules SET next_due_at=? WHERE mandate_id=?",
                        (now.astimezone(timezone.utc).isoformat(),mid))
        return mid

    def calendar(self,closed=None):
        from datetime import timedelta
        from zoneinfo import ZoneInfo
        from huohuo.data_plane import DataResponse
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        fetch = self.provider.fetch
        def calendar(req,config):
            if req.capability != "trading_calendar":
                return fetch(req,config)
            account = req.connection_ids[0]
            self.calls.append("day:"+account)
            return DataResponse("sina_tencent","L1",req.capability,
                [{"trade_date":(today+timedelta(days=i)).isoformat()}
                 for i in (-1,0,1,2) if i or account!=closed])
        self.provider.fetch=calendar

    def worker_check(self):
        status, result = self.call("/worker/discover",{},"worker-secret")
        self.assertEqual(status,200,result)
        return result

    def test_each_trading_day_check_uses_its_own_calendar_then_rechecks_on_delivery(self):
        self.calendar(closed=self.b)
        first = self.timed("交易日提醒一",self.a)
        other = self.timed("交易日提醒二",self.b)
        self.command("route",market="CN",capability="trading_calendar",mode="only",
                     connections=[self.account("新的日历偏好")],expected_revision=0)
        self.price=95
        self.core.tick()
        self.assertFalse(self.calls)
        self.worker_check()
        self.worker_check()
        self.assertCountEqual(self.calls,["day:"+self.a,"day:"+self.b])
        job=self.claim()
        self.complete(job)
        self.assertEqual(self.calls[-1],self.a)
        self.assertIsNone(self.claim())
        self.assertEqual(len(self.core.get("owner",first)["notifications"]),1)
        self.assertEqual(len(self.core.get("owner",other)["notifications"]),0)
        self.assertEqual({r[0] for r in self.db.execute(
            "SELECT connection_id FROM data_source_uses WHERE kind='execution'")},{self.a})

    def test_ordinary_due_reminder_never_fetches_and_trading_only_needs_calendar(self):
        self.calendar()
        plain = self.timed("直接提醒",None,reminder=True,trading=False)
        self.worker_check()
        self.assertFalse(self.calls)
        self.core.tick()
        detail = self.core.get("owner",plain)
        self.assertEqual(len(detail["notifications"]),1)
        self.assertEqual(detail["results"][0]["structured_result"]["kind"], "explicit_due_reminder")
        self.assertNotEqual(detail["notifications"][0].get("source_status"),"unavailable")
        self.assertTrue(self.core.notifications.in_app("owner")["items"])
        day = self.timed("交易日到期",self.a,reminder=True)
        self.assertEqual([n["capability"] for n in self.target(day)["needs"]],["trading_calendar"])
        self.worker_check()
        self.assertEqual(self.calls,["day:"+self.a])
        with patch.object(self.core.notifications,"tick"):
            self.core.tick()
        self.update(self.a,enabled=False)
        self.core.notifications.tick()
        r=self.db.execute("SELECT status FROM notification_queue WHERE mandate_id=?",(day,)).fetchone()
        self.assertEqual(r[0],"cancelled")

    def test_timeout_classification_survives_adapter_without_using_exception_message(self):
        from requests.exceptions import ReadTimeout
        mid=self.create()
        self.bind(mid,self.a,self.b)
        with patch.object(self.provider,"_quote_reader",side_effect=[ReadTimeout("private"),
                self.reader(["600519"],False)]):
            self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual(self.calls,[self.a,self.b])
        self.assertNotIn("private",str(self.api("inventory")))
        with patch.object(self.provider,"_quote_reader",side_effect=RuntimeError("TIMEOUT")):
            self.assertEqual(self.discover(97)["status"],"unavailable")
        self.assertEqual(self.calls,[self.a,self.b,self.a])

    def test_renewal_and_expiry_recovery_respect_the_original_binding(self):
        from test_source_agreements import RIGHTS
        now = int(self.registry._clock())
        self.update(self.a,scope={"rights":RIGHTS,"expires_at":now+100})
        mid = self.create()
        self.bind(mid,self.a,self.b)
        self.discover(101)
        with patch.object(self.registry,"_clock",return_value=now+150):
            self.assertFalse(self.discover(95)["checked"])
            self.assertEqual(self.target(mid)["status"],"blocked")
            self.assertIsNone(self.claim())
            self.update(self.a,scope={"rights":RIGHTS,"expires_at":now+1000})
            self.assertEqual(self.target(mid)["agreement_version"],1)
            self.assertEqual(self.discover()["status"],"ok")
            self.complete(self.claim())
        self.assertEqual(self.calls,[self.a,self.a])
        self.assertEqual(len(self.core.get("owner",mid)["notifications"]),1)

    def test_newer_received_time_wins_and_receipt_query_survives_restart(self):
        from datetime import timedelta
        mid = self.create()
        result = self.bind(mid,self.a)
        self.discover(101)
        older = dict(self.reader(["600519"],False)[0],price=95,
                     as_of=(datetime.now(timezone.utc)-timedelta(seconds=45)).isoformat())
        with patch.object(self.provider,"_quote_reader",return_value=[older]):
            self.assertEqual(self.discover(95)["status"],"unavailable")
        self.restart()
        identity = {k:result[k] for k in ("operation_id","plan_digest")}
        self.api("result",409,session_id="wrong",**identity)
        self.assertEqual(self.api("result",session_id="web",**identity),result)
        # A failed refresh holds the queued decision until a current quote is verified.
        self.assertIsNone(self.claim())
        self.assertEqual(self.discover(101)["status"],"ok")
        self.complete(self.claim())
        self.assertFalse(self.core.get("owner",mid)["notifications"])
