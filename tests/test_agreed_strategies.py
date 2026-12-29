from uuid import uuid4
from source_fixtures import directory
from test_source_agreements import Agreements, RIGHTS


class StrategyFixture(Agreements):
    def setUp(self):
        super().setUp()
        directory(self.service)
        self.strategies = self.service.strategies
        self.daily = self.account("回测日线","baostock")

    def strategy_command(self,action,payload):
        key = uuid4().hex
        code, preview = self.call("/strategies/prepare",dict(session_id="web", action=action,
                                                           request_key=key,payload=payload))
        self.assertEqual(code,200,preview)
        code, result = self.call("/strategies/commit",dict(session_id="web", request_key=key,
                                                           preview_id=preview["preview_id"],
                                                           **({"bind_sources": False} if action == "create" else {})))
        self.assertEqual(code,200,result)
        return result

    def strategy(self,name):
        n = len(self.strategies.read("owner")["strategies"])
        return self.strategy_command("create",dict(name=name,kind="momentum",params={"n":10+n},
            direction="利好",securities=[dict(code="600519",name="贵州茅台")],rationale="合成回测"))["strategy"]

    def strategy_selection(self,t,calendar):
        rows = []
        for spec in t["needs"]:
            if not spec["required"]:
                continue
            cid = self.daily if spec["capability"] == "daily_ohlcv" else calendar
            rows += self.selection({"needs":[spec]},cid)
        return rows

    def bind_strategy(self,sid,calendar):
        t = self.target(sid)
        return self.apply(self.preview("bind",target=t["key"], version=t["version"],
                          bindings=self.strategy_selection(t,calendar)))

    def enqueue(self,sid,action="backtest"):
        from huohuo.strategies.schedule import read
        plan = read(self.strategies,"owner")
        day = self.strategies.today().isoformat()
        with self.store.transaction():
            return self.strategies.tasks.enqueue("owner",plan,action,f"{day}:{sid}:{action}",
                                              {"day":day,"strategy_id":sid})


class PeriodicTests(StrategyFixture):
    def test_maximum_scheduled_daily_window_dates_and_bars_are_not_truncated(self):
        from datetime import date, timedelta
        from unittest.mock import patch
        from huohuo.strategies.schedule import DEFAULT, read
        from source_fixtures import calendar
        from test_source_gateway import Synthetic, bar
        # A seven-year window containing just one leap day. The input ceiling is
        # 2,557 days, but using it literally here would request an extra day.
        today = date(2023, 3, 1)
        with patch.object(self.strategies, "today", return_value=today):
            self.store.source_gateway.completed_cutoff = lambda: today.isoformat()
            days = [(today-timedelta(days=d)).isoformat() for d in range(2557, -1, -1)]
            calendar(self.registry, days, "owner")
            provider = Synthetic(self.registry, read=lambda req, _: [bar(day,10+i/100)
                                 for i,day in enumerate(req.expected_sessions)])
            sid = self.strategy("七年定期验证")["id"]
            current = read(self.strategies,"owner")
            payload = {k:current[k] for k in DEFAULT}
            payload.update(lookback_days=2557, strategy_ids=[sid], actions=["backtest"])
            self.strategy_command("schedule",payload)
            self.bind_strategy(sid,self.a)
            self.assertTrue(self.enqueue(sid))
            result = self.strategies.background_tick("owner")
            self.assertEqual(result["run"]["status"],"completed",result["run"].get("error"))
            request = provider.calls[0][0]
            self.assertEqual((request.start_date,request.end_date),("2016-03-01","2023-03-01"))
            records = self.strategies.read("owner",sid)["runs"]
            completed = next(record for record in records if record["id"] == result["run"]["id"])
            self.assertEqual(completed["evidence"][0]["bars"],2557)
            report = completed["result"]["backtest"]
            curve = report["extended_backtest"]["equity_curve"]
            self.assertEqual(curve["in"]["date"] + curve["out"]["date"], list(request.expected_sessions))
            code, view = self.call("/strategies", headers={"X-Huohuo-Strategy-View":"summary"})
            self.assertEqual(code, 200)
            summary = next(item for item in view["strategies"] if item["id"] == sid)["backtest"]
            self.assertNotIn("equity_curve", summary["extended_backtest"])
            for group in (summary, summary["buy_and_hold"]):
                for basis in ("net", "gross"):
                    for part in ("in", "out"):
                        self.assertEqual(set(group[basis][part]), {"summary", "fees"})
            self.assertEqual(summary["net"]["out"]["summary"],report["net"]["out"]["summary"])

    def schedule(self, members, enabled=True):
        from huohuo.strategies.schedule import DEFAULT,read
        current = read(self.strategies,"owner")
        payload = {k:current[k] for k in DEFAULT}
        payload.update(enabled=enabled,strategy_ids=members,actions=["backtest"],
                       event_candidates=False,archive_recall=False)
        return self.strategy_command("schedule",payload)

    def queued(self):
        return [r[0] for r in self.store._connect().execute("""
            SELECT target FROM data_source_job_bindings b JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id WHERE status='queued' ORDER BY target""")]

    def test_removing_member_preserves_other_due_work_and_readd_requires_new_binding(self):
        a,b = self.strategy("保留的回测")["id"],self.strategy("可移出的回测")["id"]
        self.schedule([a,b])
        for sid in (a,b):
            self.bind_strategy(sid,self.a)
            self.assertTrue(self.enqueue(sid))
        self.schedule([a])
        self.assertEqual(self.queued(),["strategy/"+a])
        self.schedule([a,b])
        self.assertEqual(self.target(a)["status"],"ready")
        self.assertEqual(self.target(b)["status"],"waiting_for_binding")
        self.assertEqual(self.queued(),["strategy/"+a])
        self.assertIsNone(self.enqueue(b))
        self.schedule([],False)
        self.assertEqual(self.queued(),[])
        self.schedule([a])
        self.assertEqual(self.target(a)["status"],"waiting_for_binding")

    def test_explicit_change_queues_one_new_test_and_replay_does_not_duplicate(self):
        sid = self.strategy("重新核验回测")["id"]
        self.bind_strategy(sid,self.a)
        self.assertEqual(self.queued(),[])
        t = self.target(sid)
        preview = self.preview("bind",target=t["key"],version=t["version"],
                               bindings=self.strategy_selection(t,self.b))
        result = self.apply(preview)
        self.assertEqual(self.apply(preview),result)
        self.assertEqual(self.queued(),["strategy/"+sid])
        self.assertTrue(result["items"][0]["revalidation"])

    def test_member_runs_backtest_in_isolation_and_keeps_binding(self):
        from test_source_gateway import Synthetic,bar
        from datetime import timedelta
        from source_fixtures import calendar
        self.store.source_gateway.completed_cutoff = lambda:self.strategies.today().isoformat()
        calendar(self.registry,[(self.strategies.today()-timedelta(days=d)).isoformat()
                                for d in range(370,-1,-1)],"owner")
        provider=Synthetic(self.registry,read=lambda req,_:[bar(day,10+i/100)
                                                           for i,day in enumerate(req.expected_sessions)])
        first, other = self.strategy("已确认的回测")["id"], self.strategy("待选源")["id"]
        self.bind_strategy(first,self.a)
        plan = self.strategies.read("owner")["automation"]
        self.assertEqual(plan["source_members"][first],"ready")
        self.assertEqual(plan["source_members"][other],"waiting_for_binding")
        self.assertIsNone(self.enqueue(other))
        self.assertIsNone(self.enqueue(first,"shadow"))
        self.assertTrue(self.enqueue(first))
        result = self.strategies.background_tick("owner")
        self.assertEqual(result["run"]["status"],"completed",result.get("run"))
        self.assertEqual(len(provider.calls),1)
        self.assertEqual(provider.calls[0][0].connection_ids,(self.daily,))
        self.assertEqual(self.target(first)["status"],"ready")
        self.assertEqual(self.target(first)["agreement_version"],1)
        self.assertEqual(self.strategies.background_tick("owner")["status"],"idle")
        self.assertEqual({r[0] for r in self.store._connect().execute(
            "SELECT connection_id FROM data_source_uses WHERE kind='backtest'")},{self.a,self.daily})
