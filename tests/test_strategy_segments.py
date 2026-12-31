"""Source-bound simulations use the existing preview, jobs and strategy ledger."""
from unittest.mock import patch
from datetime import timedelta
from uuid import uuid4

from huohuo.strategies.storage import Documents
from huohuo.strategies.schedule import read
from source_fixtures import calendar
from test_agreed_strategies import StrategyFixture
from test_source_gateway import Synthetic, bar
from test_source_removal import Removal


class SimulationTests(Removal, StrategyFixture):
    def setUp(self):
        super().setUp()
        self.docs = Documents(self.store, "owner")
        self.day = self.strategies.today()
        self.store.source_gateway.completed_cutoff = lambda: self.day.isoformat()
        self.days = [(self.day - timedelta(days=d)).isoformat() for d in range(380, -1, -1)]
        calendar(self.registry, self.days, "owner")
        self.prices = Synthetic(self.registry, read=lambda req, _: [
            bar(day, 10 + self.days.index(day) / 100) for day in req.expected_sessions])
        self.sid = self.strategy("模拟换源")["id"]
        self.bind_strategy(self.sid, self.a)

    def prepare(self, action="shadow", status=200, **extra):
        data = dict(strategy_id=self.sid, revision=self.docs.get("strategies", self.sid)["revision"], **extra)
        code, result = self.call("/strategies/prepare", dict(session_id="web", action=action,
                                                          request_key=uuid4().hex, payload=data))
        self.assertEqual(code, status, result)
        return result

    def commit(self, preview, status=200):
        code, result = self.call("/strategies/commit", dict(session_id="web", request_key=preview["request_key"],
                                                           preview_id=preview["preview_id"]))
        self.assertEqual(code, status, result)
        return result

    def test_approved_origin_runs_once(self):
        with self.store.transaction():
            strategy = self.docs.get("strategies",self.sid)
            self.docs.set("strategies",self.sid,{**strategy,"auto_shadow":True})
        self.assertTrue(self.enqueue(self.sid))
        with patch("huohuo.strategies.calculations.calc._verification_outcome", return_value=("passed",True,"通过")):
            receipt = self.strategies.background_tick("owner")
        self.assertTrue(receipt.get("shadow_job"),str(receipt["run"].get("error")))
        shadow = self.strategies.background_tick("owner")
        self.assertEqual(shadow["run"]["status"],"completed",shadow["run"].get("error"))
        self.assertTrue(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"])
        self.assertEqual(shadow["evolution"]["status"], "waiting_data")

    def start(self):
        self.assertTrue(self.enqueue(self.sid))
        run = self.strategies.background_tick("owner")
        self.assertEqual(run["run"]["status"], "completed", run["run"])
        preview = self.prepare()
        self.assertIn("新一段", preview["summary"])
        self.assertTrue(preview["starts_simulation"])
        self.assertIn("新一段", preview["source_summary"])
        self.assertIn(self.day.isoformat(), preview["summary"])
        self.assertIn("回测日线", preview["summary"])
        receipt = self.commit(preview)
        self.assertEqual(receipt["run"]["status"], "completed", receipt["run"])
        self.assertEqual(self.commit(preview), receipt)
        return receipt["snapshot"]["trajectory_id"]

    def test_rebinding_a_running_member_archives_then_rechecks_before_new_consent(self):
        other = self.strategy("保留的成员")["id"]
        self.bind_strategy(other, self.a)
        plan = read(self.strategies, "owner")
        tid = self.start()
        old = self.prepare()
        self.assertIn("沿用", old["summary"])
        self.assertFalse(old["starts_simulation"])
        self.assertEqual(self.commit(old)["run"]["status"], "skipped")
        stale = self.prepare()
        self.daily = self.account("新日线", "baostock")
        t = self.target(self.sid)
        change = self.preview("bind", target=t["key"], version=t["version"],
                              bindings=self.strategy_selection(t, self.b))
        self.assertTrue(change["plan"]["pause_simulation"])
        self.assertEqual(self.docs.get("shadows", "meta:"+self.sid)["trajectory_id"], tid)
        update = self.apply(change)
        self.assertEqual(self.apply(change), update)
        self.assertTrue(update["items"][0]["revalidation"])
        self.assertFalse(self.docs.get("shadows", "meta:"+self.sid))
        self.assertIsNone(self.enqueue(self.sid, "shadow"))
        self.commit(stale, 409)
        self.prepare(status=400)
        self.assertEqual(read(self.strategies, "owner"), plan)
        self.assertEqual(self.target(other)["status"], "ready")
        view = self.strategies.read("owner", self.sid)
        self.assertNotIn(self.sid, view["strategy_shadow"])
        archive = view["simulation_history"][self.sid][0]
        self.assertEqual((archive["trajectory_id"], archive["through"]), (tid, self.day.isoformat()))
        self.assertEqual(len(archive["history"]), 1)
        self.assertEqual(self.strategies.background_tick("owner")["run"]["status"], "completed")
        self.assertEqual(self.prices.calls[-1][0].connection_ids, (self.daily,))
        self.assertIsNone(self.enqueue(self.sid, "shadow"))
        next_run = self.prepare()
        self.assertIn("新日线", next_run["summary"])
        self.assertIn("上段", next_run["summary"])
        result = self.commit(next_run)
        self.assertEqual(result["run"]["status"], "completed", result["run"])
        self.assertNotEqual(result["snapshot"]["trajectory_id"], tid)
        view = self.strategies.read("owner", self.sid)
        self.assertEqual(view["simulation_history"][self.sid][0], archive)
        self.assertEqual(len(view["strategy_shadow"][self.sid]["history"]), 1)

    def test_first_confirmation_uses_the_displayed_cutoff_even_when_another_day_is_complete(self):
        selected = self.days[-2]
        tested = self.commit(self.prepare("backtest",start_date=self.days[-181],end_date=selected))
        self.assertEqual(tested["run"]["status"],"completed")
        initial = self.prepare()
        self.assertIn("从 "+selected+" 开始新一段",initial["summary"])
        run = self.commit(initial)
        self.assertEqual(run["run"]["status"],"completed",run["run"].get("error"))
        self.assertEqual(run["snapshot"]["track_from"],selected)
        self.assertEqual(self.prices.calls[-1][0].end_date,selected)
        self.assertFalse(run["signal_loop"]["signals"])
        updated = self.commit(self.prepare())
        self.assertEqual(updated["run"]["status"],"completed")
        self.assertEqual(self.prices.calls[-1][0].end_date,self.days[-1])
        self.assertEqual(updated["snapshot"]["trajectory_id"],run["snapshot"]["trajectory_id"])

    def test_shadow_requires_bound_backtest_and_matching_full_window(self):
        start = self.days[-181]
        end = self.day.isoformat()
        report = self.commit(self.prepare("backtest", start_date=start, end_date=end))
        self.assertEqual(report["run"]["status"], "completed", report["run"])
        self.assertEqual(self.prices.calls[-1][0].connection_ids, (self.daily,))
        preview = self.prepare()
        original = self.prices.read
        self.prices.read = lambda req, c: original(req,c)[1:]
        failed = self.commit(preview)
        self.assertEqual(failed["run"]["status"], "failed")
        self.assertFalse(self.docs.all("shadow_equity"))
        self.assertEqual(self.prices.calls[-1][0].start_date, start)
        self.prices.read = original
        success = self.commit(self.prepare())
        self.assertEqual(success["run"]["status"], "completed", success["run"])
        self.assertEqual(success["snapshot"]["track_from"], end)
        inputs = self.store.source_gateway.ledger.check("owner","shadow",success["run"]["id"],
            ("local","evidence"),result=success["run"]["result"])
        self.assertEqual({s["connection_id"] for s in inputs}, {self.daily,self.a})

    def test_renamed_account_needs_reverification_and_identical_checkpoint(self):
        tid = self.start()
        before = self.prepare()
        self.update(self.daily, name="续用原账户")
        self.commit(before, 409)
        self.prepare(status=400)
        def validate_again():
            return self.commit(self.prepare("backtest", start_date=self.days[-366], end_date=self.day.isoformat()))
        self.assertEqual(validate_again()["run"]["status"], "completed")
        self.assertIn("沿用", self.prepare()["summary"])
        self.assertEqual(self.commit(self.prepare())["run"]["status"], "skipped")
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"], tid)
        self.prices.read = lambda req, _: [bar(d,44) for d in req.expected_sessions]
        failed = self.commit(self.prepare())
        self.assertEqual(failed["run"]["status"], "failed")
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"], tid)
        self.assertEqual(self.strategies.read("owner")["automation"]["simulation_members"][self.sid],"backtest")
        self.prepare(status=400)
        self.advance_day()
        self.assertIsNone(self.enqueue(self.sid,"shadow"))
        # The revised day might no longer be in the next rolling window.
        new = self.commit(self.prepare("backtest",start_date=self.days[-130],end_date=self.days[-1]))
        self.assertEqual(new["run"]["status"],"completed")
        self.assertIn("新一段",self.prepare()["summary"])
        self.assertNotEqual(self.commit(self.prepare())["snapshot"]["trajectory_id"],tid)

    def test_fallback_during_shadow_cannot_resume_when_primary_recovers(self):
        self.assertEqual(self.docs.get("strategies",self.sid)["definition_version"],2)
        other = self.account("日线备用","baostock")
        t = self.target(self.sid)
        choices = self.strategy_selection(t,self.a)
        daily = next(n for n in t["needs"] if n["capability"]=="daily_ohlcv")
        choices = [c for c in choices if c["key"]!=daily["key"]]
        choices.extend(self.selection({"needs":[daily]},self.daily,other))
        self.apply(self.preview("bind",target=t["key"],version=t["version"],bindings=choices))
        tid = self.start()
        self.advance_day()
        original = self.prices.read
        def fallback(req,c):
            if req.connection_ids[0]==self.daily:
                raise TimeoutError()
            return original(req,c)
        self.prices.read = fallback
        self.assertTrue(self.enqueue(self.sid,"shadow"))
        result = self.strategies.background_tick("owner")
        self.assertEqual(result["run"]["status"],"failed")
        self.assertEqual([r.connection_ids[0] for r,c in self.prices.calls[-2:]],[self.daily,other])
        self.prices.read = original
        self.assertEqual(len(self.docs.all("shadow_equity")),1)
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"],tid)
        self.prepare(status=400)
        self.assertIsNone(self.enqueue(self.sid,"shadow"))
        new = self.commit(self.prepare("backtest",start_date=self.days[-150],end_date=self.days[-1]))
        self.assertEqual(new["run"]["status"],"completed")
        self.assertIn("上段",self.prepare()["summary"])
        self.assertNotEqual(self.commit(self.prepare())["snapshot"]["trajectory_id"],tid)

    def advance_day(self):
        now = self.strategies.clock()
        self.strategies.clock = lambda: now+86400
        self.day += timedelta(days=1)
        self.days.append(self.day.isoformat())

    def first_signal(self):
        self.core.notifications.save("owner",dict(expected_revision=0,enabled=True,channels=["app"],
                                                    timezone="Asia/Shanghai",quiet_hours=None))
        self.start()
        self.advance_day()
        self.assertTrue(self.enqueue(self.sid,"shadow"))
        result = self.strategies.background_tick("owner")
        self.assertEqual(result["run"]["status"],"completed")
        [signal] = result["signal_loop"]["signals"]
        return signal

    def test_notify_checks_both_facts_and_actual_channel_at_dispatch(self):
        from huohuo.data_plane.tasks import notification_allowed
        signal = self.first_signal()
        db = self.store._connect()
        read = lambda: db.execute("SELECT * FROM notification_queue WHERE source_kind='strategy_signal'").fetchone()
        self.assertTrue(notification_allowed(self.store,read()))
        with self.store.transaction():
            db.execute("UPDATE notification_queue SET body='内容已变化'")
        self.assertFalse(notification_allowed(self.store,read()))
        self.core.notifications.tick()
        self.assertEqual(read()["status"],"cancelled")
        self.assertEqual(read()["source_id"],signal["id"])

    def test_delivered_signal_keeps_receipt_but_hides_content_after_revocation(self):
        self.first_signal()
        notices = self.core.notifications
        notices.tick()
        [row] = notices.list("owner")["items"]
        self.assertEqual(row["status"],"delivered")
        self.assertTrue(row["body"])
        self.assertTrue(notices.in_app("owner")["items"])
        self.update(self.daily, enabled=False)
        [hidden] = notices.list("owner")["items"]
        self.assertEqual(hidden["status"],"delivered")
        self.assertEqual(hidden["source_status"],"unavailable")
        self.assertNotIn(row["body"],str(hidden))
        self.assertNotIn(row["title"],str(hidden))
        self.assertFalse(notices.in_app("owner")["items"])

    def test_rotation_cancels_queued_signal_without_resending(self):
        self.first_signal()
        self.update(self.daily, enabled=False)
        self.update(self.daily, enabled=True)
        self.core.notifications.tick()
        self.assertEqual([r[0] for r in self.store._connect().execute(
            "SELECT status FROM notification_queue WHERE source_kind='strategy_signal'")], ["cancelled"])

    def test_local_only_simulation_cannot_enqueue_a_signal(self):
        from test_source_agreements import RIGHTS
        self.update(self.daily,scope={"rights":{**RIGHTS,"notify":"deny"}})
        self.bind_strategy(self.sid,self.a)
        signal = self.first_signal()
        self.assertEqual(signal["notification_channels"],[])
        self.assertFalse(self.store._connect().execute("SELECT 1 FROM notification_queue").fetchone())

    def test_personalization_cannot_republish_local_or_revoked_simulation_results(self):
        from test_source_agreements import RIGHTS
        self.update(self.daily,scope={"rights":{**RIGHTS,"model":"deny","session":"deny","report":"deny"}})
        self.first_signal()
        self.core.notifications.tick()
        def metrics(chat=False):
            headers = {"X-Huohuo-Chat-Session":"advice"} if chat else None
            code, read = self.call("/personalization/read",{},headers=headers)
            self.assertEqual(code,200,read)
            code, risk = self.call("/personalization/risk",{},headers=headers)
            self.assertEqual(code,200,risk)
            return ("0.999500249875" in str(read),risk["portfolio"]["summary"]["shadow_max_drawdown"])
        self.assertEqual(metrics(),(True,0.0005))
        self.assertEqual(metrics(True),(False,None))
        self.update(self.daily,enabled=False)
        self.assertEqual(metrics(),(False,None))
        self.assertEqual(metrics(True),(False,None))

    def test_volume_breakout_run_uses_volume_in_its_original_window(self):
        from dataclasses import replace
        strategy=self.strategy_command("create",dict(name="放量突破",kind="volume_breakout",
            params={"n":10,"vol_mult":1.5},direction="利好",
            securities=[dict(code="600519",name="贵州茅台")],rationale="放量才参与"))["strategy"]
        self.bind_strategy(strategy["id"],self.a)
        fetch=self.prices.fetch
        self.prices.fetch=lambda req,c:replace(fetch(req,c),volume_verified=True,volume_unit="share",
                                               volume_unit_evidence="synthetic")
        self.prices.read=lambda req,c:[dict(bar(d,10+self.days.index(d)/100),volume=1000) for d in req.expected_sessions]
        self.assertTrue(self.enqueue(strategy["id"]))
        run=self.strategies.background_tick("owner")["run"]
        self.assertEqual(run["status"],"completed",run)
        query=dict(connection_id=self.daily,market="CN",symbol="600519",field="volume")
        result=self.api("revision",trade_date=self.day.isoformat(),**query)
        self.assertIn(("backtest",run["id"],"used"),{(r["kind"],r["id"],r["status"]) for r in result["items"]})

    def test_unused_volume_revision_does_not_break_a_price_only_track(self):
        tid = self.start()
        original = self.prices.read
        self.prices.read = lambda req,c: [dict(r,volume=1000) for r in original(req,c)]
        self.advance_day()
        updated = self.commit(self.prepare())
        self.assertEqual(updated["run"]["status"],"completed",updated["run"].get("error"))
        self.assertEqual(updated["snapshot"]["trajectory_id"],tid)
        ledger = self.store.source_gateway.ledger
        self.assertEqual(ledger.affected("owner",self.daily,["volume"]),[])
        self.assertIn(("shadow",updated["run"]["id"]),ledger.affected("owner",self.daily,["close"]))
        query=dict(connection_id=self.daily,market="CN",symbol="600519",trade_date=self.day.isoformat())
        self.assertEqual(self.api("revision",field="volume",**query)["total"],0)
        used=self.api("revision",field="close",**query)
        self.assertIn(("shadow",updated["run"]["id"],"used"),
                      {(r["kind"],r["id"],r["status"]) for r in used["items"]})

    def test_automatic_shadow_requires_current_consent_and_never_uses_yesterdays_approval(self):
        self.assertIsNone(self.enqueue(self.sid, "shadow"))
        tid = self.start()
        self.advance_day()
        first = self.enqueue(self.sid, "shadow")
        self.assertTrue(first)
        self.assertEqual(first, self.enqueue(self.sid, "shadow"))
        step = self.strategies.background_tick("owner")
        self.assertEqual(step["run"]["status"], "completed", step.get("run"))
        meta = self.docs.get("shadows","meta:"+self.sid)
        self.assertEqual((meta["trajectory_id"],meta["through"]),(tid,self.day.isoformat()))
        self.assertEqual(len(self.docs.all("shadow_equity")),2)
        self.advance_day()
        self.assertTrue(self.enqueue(self.sid,"shadow"))
        self.bind_strategy(self.sid,self.b)
        self.assertEqual(self.strategies.background_tick("owner")["run"]["action"],"backtest")
        self.assertEqual(self.strategies.background_tick("owner")["status"],"idle")
        self.assertFalse(self.docs.all("shadow_equity"))
        self.assertIsNone(self.enqueue(self.sid, "shadow"))

    def test_removal_requires_individual_ack_and_keeps_the_original_history_after_rollback(self):
        tid = self.start()
        impact = self.impact(self.daily)
        [item] = impact["items"]
        self.assertIn("rebind",item["allowed"])
        self.assertIn("rebind",item["confirmations"])
        self.daily = self.account("新日线","baostock")
        impact = self.impact(impact["connection_id"])
        [item] = impact["items"]
        choice = self.choice(item,"rebind",self.strategy_selection(item,self.a))
        self.api("preview",400,session_id="web",operation="remove",connection_id=impact["connection_id"],
            expected_revision=impact["revision"],impact_version=impact["version"],
            choices=[{k:v for k,v in choice.items() if k!="ack"}])
        plan = self.remove(impact,[choice])
        with patch("huohuo.data_plane.source_removal._remove_account",side_effect=RuntimeError("rollback")):
            with self.assertRaises(RuntimeError):
                from huohuo.data_plane.agreements import command
                command(self.registry,"owner",dict(action="commit",session_id="web",confirmation=plan["confirmation"]))
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"],tid)
        result = self.apply(plan)
        self.assertEqual(self.apply(plan),result)
        self.assertIsNone(self.docs.get("shadows","meta:"+self.sid))
        self.assertTrue(result["items"][0]["revalidation"])
        self.assertEqual(self.strategies.read("owner")["simulation_history"][self.sid][0]["trajectory_id"],tid)

    def test_confirmed_account_token_rotation_does_not_splice_revised_prices(self):
        from huohuo.data_plane import DataResponse
        from test_source_agreements import RIGHTS
        class Calendar:
            meta = self.registry.get_meta("tushare_pro")
            def fetch(inner, request, config):
                return DataResponse("tushare_pro",inner.meta.tier,"trading_calendar",
                                    [{"trade_date":d} for d in self.days])
        self.registry.register(Calendar())
        key = self.command("add",adapter_id="tushare_pro",name="日历",enabled=True,
            config={"token":"test-key-one"},scope={"rights":RIGHTS})["connection_id"]
        self.bind_strategy(self.sid,key)
        tid = self.start()
        self.update(key,config={"token":"test-key-two"},scope={"rights":RIGHTS},enabled=True)
        self.prepare(status=400)
        def rerun():
            req = self.prepare("backtest", start_date=self.days[-366], end_date=self.day.isoformat())
            self.assertNotIn("test-key",str(req))
            self.assertEqual(self.commit(req)["run"]["status"],"completed")
        rerun()
        self.assertIn("沿用",self.prepare()["summary"])
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"],tid)
        self.prices.read = lambda req, _: [bar(d,42) for d in req.expected_sessions]
        rerun()
        self.assertIsNone(self.enqueue(self.sid,"shadow"))
        self.assertIn("新一段", self.prepare()["summary"])
        self.assertNotEqual(self.commit(self.prepare())["snapshot"]["trajectory_id"],tid)

    def test_legacy_and_pool_volume_rules_do_not_guess_a_unit(self):
        from huohuo.strategies.calculations import backtest, shadow_result
        from huohuo.research_entities.toolbox.context import ToolUnavailable
        def data(*_):
            return {"records":[bar(d) for d in self.days[-100:]],"volume_unit":"unknown"}
        for pool in (None, {"ranking_days":20,"rebalance_days":5,"top_n":1}):
            s = dict(id="fixture",name="旧策略",symbols=["600519","000001"],kind="volume_breakout",
                     params={"n":12,"multiple":1.5},asset_pool=pool)
            with self.assertRaisesRegex(ToolUnavailable,"成交量单位"):
                backtest(s,{"start_date":self.days[-100],"end_date":self.day.isoformat()},data,self.strategies.clock)
            with self.assertRaisesRegex(ToolUnavailable,"成交量单位"):
                shadow_result(s,self.docs,data,self.day,self.strategies.clock)

    def test_other_member_removed_while_update_queued_preserves_simulation_and_original_hour(self):
        from huohuo.strategies.schedule import DEFAULT
        other = self.strategy("另一成员")["id"]
        self.bind_strategy(other,self.b)
        tid = self.start()
        plan = read(self.strategies,"owner")
        self.advance_day()
        self.assertTrue(self.enqueue(self.sid,"shadow"))
        payload = {k:plan[k] for k in DEFAULT}
        payload.update(actions=["backtest","shadow"],strategy_ids=[self.sid])
        self.strategy_command("schedule",payload)
        current = self.strategies.read("owner")["automation"]
        self.assertEqual((current["daily_time"],current["simulation_members"]), (plan["daily_time"],{self.sid:"active"}))
        step = self.strategies.background_tick("owner")
        self.assertEqual(step["run"]["status"],"completed",step.get("run"))
        self.assertEqual(self.docs.get("shadows","meta:"+self.sid)["trajectory_id"],tid)
        self.assertEqual(len(self.docs.all("shadow_equity")),2)

    def test_switch_during_manual_backtest_rolls_back_both_result_and_evidence(self):
        original = self.prices.read
        def changed(req, config):
            self.bind_strategy(self.sid,self.b)
            return original(req,config)
        self.prices.read = changed
        preview = self.prepare("backtest",start_date=self.days[-181],end_date=self.day.isoformat())
        receipt = self.commit(preview)
        self.assertEqual(receipt["run"]["status"],"failed")
        self.assertFalse(self.docs.get("strategies",self.sid)["backtest"])
        self.assertFalse(self.store._connect().execute(
            "SELECT 1 FROM data_source_uses WHERE object_id=?",(receipt["run"]["id"],)).fetchone())
        self.assertEqual(self.target(self.sid)["agreement_version"],2)
