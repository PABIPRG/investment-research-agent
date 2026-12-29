"""A strategy uses the real instance's policy and evidence, including after confirmation."""
from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from huohuo.strategies.storage import Documents
from source_fixtures import calendar
from test_agreed_strategies import StrategyFixture
from test_source_agreements import RIGHTS
from test_source_gateway import Synthetic, bar
from test_strategy_composable import strategy_payload


class ComposedSources(StrategyFixture):
    def setUp(self):
        super().setUp()
        self.day = self.strategies.today()
        self.store.source_gateway.completed_cutoff = lambda: self.day.isoformat()
        self.docs = Documents(self.store, "owner")
        self.days = [(self.day - timedelta(days=i)).isoformat() for i in range(1100,-1,-1)]
        calendar(self.registry,self.days,"owner",grant_default=False)
        self.stock = Synthetic(self.registry,read=self.prices)

    def prices(self, req, _):
        if req.capability == "intraday_ohlcv":
            return [dict(bar(day,10+i/1000),timestamp=day+"T"+t+"+08:00",volume=1000)
                    for i,day in enumerate(req.expected_sessions)
                    for t in ("10:00","10:30","11:00","11:30","13:30","14:00","14:30","15:00")]
        return [dict(bar(day,10+i/1000),volume=1000) for i,day in enumerate(req.expected_sessions)]

    def command_for(self, sid, action, **kwargs):
        return self.strategy_command(action,dict(strategy_id=sid,
            revision=self.docs.get("strategies",sid)["revision"],**kwargs))

    def create(self, timeframe="1d", board=False):
        data = strategy_payload()
        data["rule"]["timeframe"] = timeframe
        if board:
            del data["securities"]
            data["universe"] = {"name":"光伏"}
        return self.strategy_command("create",data)["strategy"]["id"]

    def test_daily_composition_binds_a_complete_window_and_starts_the_same_segment(self):
        sid = self.create()
        self.bind_strategy(sid,self.a)
        tested = self.command_for(sid,"backtest",start_date=self.days[-180],end_date=self.days[-1])
        self.assertEqual(tested["run"]["status"],"completed",tested["run"]["error"])
        self.assertNotIn("records",tested["run"]["evidence"][0])
        self.assertEqual(tested["backtest"]["source_validation"]["through"],self.days[-1])
        started = self.command_for(sid,"shadow")
        self.assertEqual(started["run"]["status"],"completed",started["run"]["error"])
        self.assertEqual(started["snapshot"]["validated_by"],tested["run"]["id"])
        self.assertEqual(self.command_for(sid,"shadow")["run"]["status"],"skipped")

    def test_disabled_minute_upstream_cannot_reach_the_old_sdk_or_change_a_run(self):
        sid = self.create("30m")
        self.command("upstream",upstream="baostock",enabled=False,expected_revision=0)
        with patch("huohuo.market.baostock_minute.fetch",return_value=[]) as direct, \
             patch.object(self.strategies.history.ctx,"call_akshare",return_value=[]) as fallback:
            tested = self.command_for(sid,"backtest",start_date=self.days[-90],end_date=self.days[-1])
        direct.assert_not_called()
        fallback.assert_not_called()
        self.assertEqual(tested["run"]["status"],"failed")
        self.assertFalse(self.docs.get("strategies",sid)["backtest"])

    def bind_minutes(self,target,required):
        selections = []
        for need in required:
            cid = self.a if need["capability"] == "trading_calendar" else self.daily
            selections += self.selection({"needs":[need]},cid)
        self.apply(self.preview("bind",target=target["key"],version=target["version"],bindings=selections))

    def test_minute_needs_are_not_daily_and_use_only_the_agreed_price_connection(self):
        sid = self.create("30m")
        target = self.target(sid)
        required = [n for n in target["needs"] if n["required"]]
        self.assertEqual({n["capability"] for n in required},{"intraday_ohlcv","trading_calendar"})
        self.bind_minutes(target,required)
        result = self.command_for(sid,"backtest",start_date=self.days[-90],end_date=self.days[-1])
        self.assertEqual(result["run"]["status"],"completed",result["run"]["error"])
        request = self.stock.calls[-1][0]
        self.assertEqual((request.connection_ids,request.adjustment,request.params["timeframe"]),
                         ((self.daily,),"qfq","30m"))
        self.assertEqual(result["run"]["evidence"][0]["bars"],90*8)
        self.assertIn("volume",result["backtest"]["source_validation"]["bar_fields"])
        self.assertEqual(self.command_for(sid,"shadow")["run"]["status"],"completed")

    def test_new_intervals_use_the_bound_provider_and_preserve_complete_reports(self):
        def bars(req, _):
            step = int(req.params["timeframe"][:-1])
            return [dict(bar(day,10+i/1000),timestamp=f"{day}T{m//60:02}:{m%60:02}:00+08:00")
                    for i,day in enumerate(req.expected_sessions)
                    for t in (570,780) for m in range(t+step,t+121,step)]
        self.stock.read = bars
        for period in ("5m", "15m", "60m"):
            with self.subTest(period=period):
                sid = self.create(period)
                target = self.target(sid)
                self.bind_minutes(target,[n for n in target["needs"] if n["required"]])
                result = self.command_for(sid, "backtest", start_date=self.days[-90], end_date=self.days[-1])
                self.assertEqual(result["run"]["status"], "completed", result["run"]["error"])
                request = self.stock.calls[-1][0]
                self.assertEqual((request.connection_ids, request.adjustment, request.params["timeframe"]),
                                 ((self.daily,), "qfq", period))
                self.assertEqual(result["run"]["evidence"][0]["bars"], 90 * (240 // int(period[:-1])))
                self.assertIn("equity_curve", result["backtest"]["extended_backtest"])
                headers = {"X-Huohuo-Strategy-View": "summary"}
                code, view = self.call("/strategies", headers=headers)
                self.assertEqual(code, 200)
                summary = next(item for item in view["strategies"] if item["id"] == sid)["backtest"]
                self.assertNotIn("equity_curve", summary["extended_backtest"])
                self.assertNotIn("completed_trades", summary)
                self.assertEqual(summary["out_of_sample"], result["backtest"]["out_of_sample"])
                run = next(item for item in view["runs"] if item["id"] == result["run"]["id"])
                self.assertNotIn("equity_curve", run["result"]["backtest"]["extended_backtest"])
                self.assertIn("equity_curve", self.docs.get("strategies",sid)["backtest"]["extended_backtest"])

    def test_missing_bar_in_the_middle_of_5m_history_rejects_the_whole_result(self):
        def incomplete(req, _):
            rows = [dict(bar(day,10),timestamp=f"{day}T{m//60:02}:{m%60:02}:00+08:00")
                    for day in req.expected_sessions
                    for t in (570,780) for m in range(t+5,t+121,5)]
            del rows[len(rows)//2]
            return rows
        self.stock.read = incomplete
        sid = self.create("5m")
        target = self.target(sid)
        self.bind_minutes(target,[n for n in target["needs"] if n["required"]])
        result = self.command_for(sid,"backtest",start_date=self.days[-90],end_date=self.days[-1])
        self.assertEqual(result["run"]["status"], "failed")
        self.assertIn("未完整覆盖",result["run"]["error"])
        self.assertFalse(self.docs.get("strategies",sid)["backtest"])

    def snapshot(self):
        return {"index_code":"970035","canonical_name":"深证光伏","index_name":"深证光伏",
                "members":[{"code":"600519","name":"贵州茅台"}],"snapshot_kind":"current_snapshot",
                "source":"国证","source_url":"https://www.cnindex.com.cn/","as_of":self.days[-2],
                "fetched_at":self.days[-2]+"T10:00:00+08:00","historical_backtest":False,
                "future_shadow":True,"notice":"当前样本"}

    def test_board_no_model_rights_or_disabled_source_never_fetches_for_chat(self):
        self.update("directory",scope={"rights":{**RIGHTS,"model":"deny"}})
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()) as direct:
            code, result = self.call("/strategies/query",dict(universe_name="光伏",chat_session_id="chat"))
            direct.assert_not_called()
            self.assertNotEqual(code,200,result)
            self.assertNotIn("members",str(result))
            self.update("directory",enabled=False)
            code, _ = self.call("/strategies/query",dict(universe_name="光伏"))
            self.assertNotEqual(code,200)
            direct.assert_not_called()

    def test_board_read_uses_personal_query_defaults_and_only_chat_rights_after_grant(self):
        # A survey of a sector is one bounded snapshot, not a multi-symbol batch
        # query. Personal defaults cover local reads and chat only adds forwarding.
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()) as fetch:
            code, result = self.call("/strategies/query",dict(universe_name="光伏"))
            self.assertEqual(code,200,result)
            self.assertEqual(result["universe"]["members"][0]["code"],"600519")
            code, result = self.call("/strategies/query",dict(universe_name="光伏",chat_session_id="chat"))
            self.assertNotEqual(code,200,result)
            self.assertIn("使用范围",str(result))
            self.assertNotIn("members",str(result))
            self.assertEqual(fetch.call_count,1)
            preview = self.preview("grant_chat",connection_id="directory",market="CN",
                                   capability="sector_membership",upstream="cnindex")
            self.apply(preview)
            code, result = self.call("/strategies/query",dict(universe_name="光伏",chat_session_id="chat"))
            self.assertEqual(code,200,result)
            self.assertEqual(result["universe"]["members"][0]["code"],"600519")
            self.assertEqual(fetch.call_count,2)
        rights = self.catalog.get("owner","directory").rights("CN","sector_membership","cnindex")
        self.assertEqual(rights["model"],"allow")
        self.assertEqual(rights["batch"],"unknown")
        self.assertEqual(rights["retain"],"unknown")

    def test_binding_revoked_between_board_preview_and_save_rejects_without_refetch(self):
        self.update("directory",scope={"rights":RIGHTS})
        data = strategy_payload()
        data.pop("securities")
        data["universe"] = {"name":"光伏"}
        req = dict(action="create",payload=data,session_id="web",request_key=uuid4().hex)
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()) as fetch:
            code, preview = self.call("/strategies/prepare",req)
            self.assertEqual(code,200,preview)
            self.assertTrue(preview["source_plan"]["ready"])
            self.assertNotIn("确认来源后仍需回测", preview["summary"])
            self.assertIn("确认模拟起点", preview["summary"])
            self.assertEqual(self.call("/strategies/prepare",req)[1],preview)
            fetch.assert_called_once()
            self.update("directory",enabled=False)
            code, _ = self.call("/strategies/commit",dict(session_id="web",request_key=req["request_key"],
                                                          preview_id=preview["preview_id"]))
            self.assertIn(code,(400,409))
        self.assertEqual(self.docs.all("strategies"),{})

    def test_forward_snapshot_requires_consent_but_never_a_fictitious_backtest(self):
        self.update("directory",scope={"rights":RIGHTS})
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()):
            sid = self.create(board=True)
        self.bind_strategy(sid,self.a)
        self.assertIsNone(self.enqueue(sid,"backtest"))
        self.assertIsNone(self.enqueue(sid,"shadow"))
        view = self.strategies.read("owner",sid)
        self.assertEqual(view["automation"]["simulation_members"][sid],"confirm")
        started = self.command_for(sid,"shadow")
        self.assertEqual(started["run"]["status"],"completed",started["run"]["error"])
        self.assertFalse(started["strategy"]["backtest"])
        self.assertEqual(started["snapshot"]["track_from"],self.days[-1])
        self.assertEqual(self.strategies.read("owner",sid)["automation"]["simulation_members"][sid],"active")
        self.update("directory",enabled=False)
        self.assertIsNone(self.enqueue(sid,"shadow"))

    def test_snapshot_rebinding_archives_tracking_without_scheduling_a_fake_history(self):
        self.update("directory",scope={"rights":RIGHTS})
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()):
            sid = self.create(board=True)
        self.bind_strategy(sid,self.a)
        started = self.command_for(sid,"shadow")
        self.assertEqual(started["run"]["status"],"completed")
        t = self.target(sid)
        change = self.preview("bind",target=t["key"],version=t["version"],
                              bindings=self.strategy_selection(t,self.b))
        self.assertFalse(change["plan"]["revalidate"])
        self.assertTrue(change["plan"]["pause_simulation"]["forward_only"])
        receipt = self.apply(change)
        self.assertNotIn("revalidation",receipt["items"][0])
        self.assertFalse(self.strategies.tasks.views("owner"))
        self.assertEqual(self.strategies.read("owner",sid)["automation"]["simulation_members"][sid],"confirm")
        self.assertIsNone(self.docs.get("shadows","meta:"+sid))
        self.assertNotEqual(started["snapshot"]["trajectory_id"],
                            self.command_for(sid,"shadow")["snapshot"]["trajectory_id"])

    def test_historical_board_cannot_start_tracking_or_schedule_out_of_period_runs(self):
        self.update("directory",scope={"rights":RIGHTS})
        data = strategy_payload()
        del data["securities"]
        data["universe"] = {"name":"光伏","as_of":self.days[-45]}
        snapshot = dict(self.snapshot(),as_of=self.days[-45],
                        membership_valid_from=self.days[-120],membership_valid_to=self.days[-2])
        with patch("huohuo.market.sector_membership.members_as_of",return_value=snapshot):
            sid = self.strategy_command("create",data)["strategy"]["id"]
        self.bind_strategy(sid,self.a)
        self.assertNotIn(sid,self.strategies.read("owner",sid)["automation"].get("simulation_members",{}))
        self.assertNotIn("revalidation",self.bind_strategy(sid,self.b)["items"][0])
        self.assertFalse(self.strategies.tasks.views("owner"))
        for action, dates, reason in [
            ("shadow",{},"历史时点"),
            ("backtest",{"start_date":self.days[-120],"end_date":self.days[-1]},"固定成分"),
        ]:
            code,error = self.call("/strategies/prepare",dict(session_id="web",action=action,
                request_key=uuid4().hex,payload=dict(strategy_id=sid,
                revision=self.docs.get("strategies",sid)["revision"],**dates)))
            self.assertEqual(code,400,error)
            self.assertIn(reason,str(error))

    def test_composed_security_picker_identity_is_rechecked_before_commit(self):
        from huohuo.research_entities.security_identity import normalize
        data = strategy_payload()
        stock = normalize([dict(code="600519",name="贵州茅台",kind="stock",exchange="SSE")])[0]
        stock["source_evidence"] = [{"provider":"synthetic"}]
        data["securities"][0]["security"] = {k:stock[k] for k in ("entity_id","instrument_key","identity_version")}
        req = dict(action="create",payload=data,session_id="web",request_key=uuid4().hex)
        with patch("huohuo.research_entities.security_search.cached_name",return_value=stock) as found:
            code, preview = self.call("/strategies/prepare",req)
            self.assertEqual(code,200,preview)
            found.return_value = dict(stock,identity_version="changed")
            code, _ = self.call("/strategies/commit",dict(session_id="web",request_key=req["request_key"],
                                                          preview_id=preview["preview_id"]))
            self.assertEqual(code,409)
            self.assertEqual(self.docs.all("strategies"),{})
            found.return_value = stock
            strategy = self.strategy_command("create",data)["strategy"]
            self.assertEqual(strategy["securities"][0]["instrument_key"],stock["instrument_key"])

    def test_basket_etf_cannot_enter_composable_universe(self):
        data = strategy_payload()
        data["securities"] = [dict(code="510300",name="基金")]
        code, _ = self.call("/strategies/prepare",dict(action="create",payload=data,session_id="web",
                                                        request_key=uuid4().hex))
        self.assertEqual(code,400)
        self.update("directory",scope={"rights":RIGHTS})
        values = self.snapshot()
        values["members"].extend(data["securities"])
        with patch("huohuo.market.sector_membership.current_members",return_value=values):
            sid = self.create(board=True)
        item = self.docs.get("strategies",sid)
        self.assertEqual(item["symbols"],["600519"])
        self.assertEqual(item["universe"]["excluded_members"][0]["code"],"510300")

    def advance(self):
        self.day += timedelta(days=1)
        self.days.append(self.day.isoformat())
        now = self.strategies.clock()
        self.strategies.clock = lambda: now+86400

    def test_current_membership_tracks_new_sessions_and_stops_when_directory_is_revoked(self):
        self.update("directory",scope={"rights":RIGHTS})
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()):
            sid = self.create(board=True)
        self.bind_strategy(sid,self.a)
        first = self.command_for(sid,"shadow")
        self.advance()
        second = self.command_for(sid,"shadow")
        self.assertEqual(second["run"]["status"],"completed",second["run"]["error"])
        self.assertEqual(first["snapshot"]["trajectory_id"],second["snapshot"]["trajectory_id"])
        self.assertEqual(first["run"]["id"],second["snapshot"]["validated_by"])
        self.assertEqual(self.docs.get("shadows","meta:"+sid)["through"],self.days[-1])
        self.advance()
        self.update("directory",enabled=False)
        before = len(self.stock.calls)
        self.assertIsNone(self.enqueue(sid,"shadow"))
        code, _ = self.call("/strategies/prepare",dict(session_id="web",action="shadow",
            request_key=uuid4().hex,payload=dict(strategy_id=sid,revision=second["strategy"]["revision"])))
        self.assertNotEqual(code,200)
        self.assertEqual(before,len(self.stock.calls))

    def test_minute_replay_detects_restatement_in_one_bar(self):
        sid = self.create("30m")
        target = self.target(sid)
        self.bind_minutes(target,[n for n in target["needs"] if n["required"]])
        tested = self.command_for(sid,"backtest",start_date=self.days[-100],end_date=self.days[-1])
        self.assertEqual(tested["run"]["status"],"completed",tested["run"]["error"])
        first = self.command_for(sid,"shadow")
        self.assertEqual(first["run"]["status"],"completed",first["run"]["error"])
        self.advance()
        def revised(req, config):
            records = self.prices(req,config)
            records[-10]["volume"] += 1
            return records
        self.stock.read = revised
        changed = self.command_for(sid,"shadow")
        self.assertEqual(changed["run"]["status"],"failed")
        self.assertIn("修订",changed["run"]["error"])
        self.assertEqual(self.docs.get("shadows","meta:"+sid)["through"],self.days[-2])

    def test_recent_minute_from_sina_must_contain_every_session(self):
        from huohuo.data_plane import AkShareProvider
        self.update("akshare",scope={"rights":RIGHTS})
        sid = self.create("30m")
        requested = []
        def read(message):
            requested.append(message)
            rows = [dict(bar(day,10+i/100),day=day+" "+t)
                    for i,day in enumerate(self.days[-44:])
                    for t in ("10:00","10:30","11:00","11:30","13:30","14:00","14:30","15:00")]
            if len(requested)==1:del rows[12]
            return {"records":rows}
        self.registry.register(AkShareProvider(caller=read))
        args = dict(start_date=self.days[-44],end_date=self.days[-1])
        failed = self.command_for(sid,"backtest",**args)
        self.assertEqual(failed["run"]["status"],"failed")
        self.assertFalse(self.docs.get("strategies",sid)["backtest"])
        ok = self.command_for(sid,"backtest",**args)
        self.assertEqual(ok["run"]["status"],"completed",ok["run"]["error"])
        self.assertEqual(requested[0]["kwargs"],dict(symbol="sh600519",period="30",adjust=""))
        self.assertEqual(ok["run"]["evidence"][0]["bars"],44*8)
        self.assertEqual(len(requested),2)
        self.assertFalse(self.stock.calls)

    def test_chat_creation_rechecks_model_rights_on_preview_and_commit(self):
        data = strategy_payload()
        del data["securities"]
        data["universe"] = {"name":"光伏"}
        args=dict(session_id="chat",chat_session_id="chat",action="create",payload=data,request_key=uuid4().hex)
        self.update("directory",scope={"rights":{**RIGHTS,"model":"deny"}})
        with patch("huohuo.market.sector_membership.current_members",return_value=self.snapshot()) as fetch:
            code, _ = self.call("/strategies/prepare",args)
            self.assertNotEqual(code,200)
            fetch.assert_not_called()
            self.update("directory",scope={"rights":RIGHTS})
            code, preview = self.call("/strategies/prepare",args)
            self.assertEqual(code,200,preview)
            self.assertIn('100%',str(preview["review"]))
            self.update("directory",scope={"rights":{**RIGHTS,"model":"deny"}})
            code, _ = self.call("/strategies/commit",dict(session_id="chat",chat_session_id="chat",
                            request_key=args["request_key"],preview_id=preview["preview_id"]))
            self.assertIn(code,(400,409))
        self.assertEqual(self.docs.all("strategies"),{})
