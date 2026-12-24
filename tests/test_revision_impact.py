"""Scenario 34. Read actual, attested uses without requesting corrected values."""
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import json
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.data_plane import DataGateway, DataRequest, TokenBucketLimiter
from huohuo.data_plane.agreements import command
from huohuo.data_plane.revision_keys import keys
from huohuo.deliverables.service import Deliverables
from source_fixtures import calendar
from test_agreed_execution import CheckFixture
from test_source_connections import SourceCase
from test_source_gateway import Synthetic, daily, bar
import test_source_delivery as files


def ids(result,kind):
    return {r["id"] for r in result["items"] if r["kind"]==kind}


class RevisionImpact(SourceCase):
    def setUp(self):
        super().setUp()
        self.tick = 0
        def advance(interval):
            self.tick += interval
        self.gateway = DataGateway(self.reg,limiter=TokenBucketLimiter(clock=lambda:self.tick,sleep=advance))
        self.ledger = self.gateway.ledger
        self.rights = dict(files.RIGHTS,retain="allow",raw_export="allow")
        self.change("baostock","grant",scope={"rights":self.rights})
        self.provider = Synthetic(self.reg)
        self.bodies = {}
        self.files = Deliverables(self.path.parent,lambda p,s,key:self.bodies[key],ledger=self.ledger)
        self.query = dict(action="revision",connection_id="baostock",market="CN",
                          symbol="600519",trade_date="2025-01-02",field="volume")

    def use(self,key,*,role="filter",fields=("volume",),symbol="600519",days=None,
            session="chat",version=1,legacy=False):
        request=daily(connection_ids=("baostock",))
        days=days or request.expected_sessions
        request=replace(request,symbol=symbol,expected_sessions=days)
        self.provider.read=lambda q,_:[dict(bar(d),volume=version,private=files.PRIVATE) for d in days]
        response=self.gateway.fetch(request)
        source=response.provenance
        body=self.bodies[key]={"status":"ok","data":{"rows":response.records}}
        with self.store.transaction():
            if legacy:
                source={k:v for k,v in source.items() if k not in ("market_fields","sessions")}
                self.ledger.adopt("local",source)
            self.ledger.bind("local",session,"tool",key,[source],body,role=role,fields=fields)
        return source

    def read(self,**updates):
        with patch.object(self.provider,"fetch",side_effect=AssertionError("no lookup")):
            return command(self.reg,"local",{**self.query,**updates},deliverables=self.files)

    def test_ticker_day_selected_fields_and_the_original_version_are_independent(self):
        first=self.use("screened")
        self.use("price",role="calculation",fields=("close",))
        self.use("other",symbol="000001")
        self.use("other-day",days=("2025-01-01","2025-01-03"))
        second=self.use("new",version=2)
        target=self.read(source_version=first["result_digest"][:16])
        self.assertEqual(ids(target,"tool"),{"screened"})
        self.assertEqual(target["items"][0]["status"],"used")
        self.assertEqual(target["items"][0]["roles"],["filter"])
        self.assertEqual(ids(self.read(source_version=second["result_digest"]),"tool"),{"new"})
        self.assertEqual(ids(self.read(),"tool"),{"screened","new"})
        self.assertEqual(ids(self.read(field="close"),"tool"),{"price"})
        self.assertEqual(self.read(market="BSE")["total"],0)
        self.assertEqual(self.read(connection_id="sina_tencent")["total"],0)
        self.assertEqual(command(self.reg,"other",self.query)["total"],0)
        self.assertEqual(self.ledger.affected("local","baostock",["volume"],symbol="600519",
                         trade_date="2025-01-02",source_version=first["result_digest"]),[("tool","screened")])
        self.assertNotIn(files.PRIVATE,str(target))
        self.assertNotIn(files.PRIVATE,str(list(map(tuple,self.db.execute("SELECT * FROM data_source_uses")))))
        self.assertEqual(self.read(source_version=first["result_digest"][:16]),target)

    def test_report_inherits_a_hidden_filter_but_projection_removes_unselected_columns(self):
        self.use("value",role="value",fields=("close","volume"),session="close")
        unaffected=self.files.create("local","close","table",files.SourceDeliveryTests.raw("value"))
        self.use("selected")
        self.use("values",role="value",fields=("close","volume"))
        table=self.files.create("local","chat","table",files.SourceDeliveryTests.raw("values"))
        analysis=self.files.create("local","chat","report",files.SourceDeliveryTests.spec())
        result=self.read()
        self.assertEqual(ids(result,"delivery"),{table["id"],analysis["id"]})
        self.assertNotIn(unaffected["id"],str(result))
        self.assertEqual(ids(self.read(field="close"),"delivery"),{unaffected["id"],table["id"],analysis["id"]})
        self.assertNotIn("reference_json",json.dumps(result))
        self.assertNotIn("chat",json.dumps(result))
        self.assertNotIn(files.PRIVATE,str(result))
        self.assertNotIn("file_path",str(result))
        damaged=self.files.root/table["id"]/"manifest.json"
        damaged.write_text(damaged.read_text().replace("selected","tampered"))
        result=self.read()
        self.assertTrue(result["incomplete"])
        self.assertNotIn(table["id"],ids(result,"delivery"))

    def test_legacy_uncertainty_missing_members_and_revocation_are_not_negative_proof(self):
        self.use("partial",fields=(),legacy=True)
        self.use("unknown",fields=())
        result=self.read()
        self.assertEqual({r["status"] for r in result["items"]},{"possible"})
        self.assertEqual(ids(self.read(symbol="000001"),"tool"),{"partial"})
        self.assertEqual(self.read(trade_date="2024-12-30")["total"],0)
        self.db.execute("DELETE FROM data_source_uses WHERE object_id='partial'")
        self.assertTrue(self.read()["incomplete"])
        self.change("baostock","stop",enabled=False)
        disabled=self.read()
        self.assertTrue(disabled["incomplete"])
        self.assertEqual(disabled["items"],[])
        self.assertNotIn("unknown",str(disabled))

    def test_legacy_display_columns_do_not_prove_what_the_model_saw(self):
        self.use("table",role="value",fields=("close",),legacy=True)
        raw=self.files.create("local","chat","raw",files.SourceDeliveryTests.raw("table"))
        analysis=self.files.create("local","chat","report",files.SourceDeliveryTests.spec())
        result=self.read()
        self.assertEqual(ids(result,"delivery"),{analysis["id"]})
        self.assertNotIn(raw["id"],str(result))
        self.assertEqual(result["used"],0)
        self.assertTrue(result["possible"])

    def test_old_batch_and_partial_turnover_only_establish_possible_use(self):
        provider = self.gateway.fetch(daily(connection_ids=("baostock",))).provenance
        previous = {k:v for k,v in provider.items() if k!="field_days"}
        with self.store.transaction():
            for key,source,formula in (
                ("batch",dict(previous,actions=[*previous["actions"],"batch"]),""),
                ("bars",dict(previous,market_fields={"600519":["amount","close"]}),"market.technical"),
            ):
                body = self.bodies[key] = {"status":"ok","data":{"records":[{"code":"600519"}]}}
                self.ledger.adopt("local",source)
                self.ledger.bind("local","chat","tool",key,[source],body,fields=("code",),formula=formula)
        self.assertEqual(self.read(field="amount")["possible"],2)
        self.assertEqual(self.read(field="close")["possible"],1)
        self.assertEqual(self.read(field="close")["used"],1)
        self.assertEqual(self.read(symbol="000001",field="amount")["total"],0)
        self.assertEqual(self.read(trade_date="2025-01-06",field="amount")["total"],0)

    def test_cannot_claim_another_principal_or_ask_for_ambiguous_inputs(self):
        for changes in (dict(principal="other"),dict(symbol="600519,000001"),dict(symbol=600519),
                        dict(market="CN",symbol="00700"),dict(market="all"),
                        dict(trade_date="2025-02-29"),dict(field="secret"),dict(source_version="abcd"),
                        dict(page=True),dict(page=-1),dict(field=["volume"])):
            with self.subTest(changes=changes),self.assertRaises(Invalid):
                self.read(**changes)

    def test_pages_are_stable_and_a_later_tool_is_not_added_to_a_published_report(self):
        self.use("p",role="value",fields=("close",))
        report=self.files.create("local","chat","page",files.SourceDeliveryTests.spec())
        for n in range(23):
            self.use(f"item{n}")
        first=self.read()
        second=self.read(page=2)
        self.assertEqual((first["total"],len(first["items"]),first["more"]),(23,20,True))
        self.assertEqual((second["total"],len(second["items"]),second["more"]),(23,3,False))
        self.assertEqual(ids(first,"tool")|ids(second,"tool"),{f"item{i}" for i in range(23)})
        self.assertEqual(first,self.read(page=1))
        self.assertNotIn(report["id"],str(first)+str(second))

    def test_local_read_does_not_grant_chat_access_or_disclose_report_titles(self):
        self.change("baostock","local-only",scope={"rights":dict(self.rights,session="deny",model="deny")})
        self.use("local-use")
        self.assertEqual(ids(self.read(),"tool"),{"local-use"})
        denied=self.read(action="revision_chat")
        self.assertTrue(denied["incomplete"])
        self.assertEqual(denied["total"],0)
        self.assertNotIn("local-use",str(denied))
        # A forbidden match and a forbidden miss must be indistinguishable.
        self.assertEqual(denied,self.read(action="revision_chat",symbol="000001"))
        self.assertFalse(self.read(action="revision_chat",connection_id="sina_tencent")["incomplete"])

    def test_revoked_report_cannot_taint_another_connections_search(self):
        self.use("tool")
        self.files.create("local","chat","report",files.SourceDeliveryTests.spec())
        self.change("baostock","off",enabled=False)
        self.assertTrue(self.read()["incomplete"])
        other=self.read(connection_id="sina_tencent")
        self.assertFalse(other["incomplete"])
        self.assertEqual(other["total"],0)

    def test_quote_days_come_from_the_exchange_not_the_time_of_download(self):
        request=DataRequest("quote_snapshot",market="HKEX")
        data=keys(request,[dict(code="00700",as_of="2025-01-01T20:00:00Z"),
                           dict(code="09988",observed_at="2025-01-02T00:00:00Z")])
        self.assertEqual(data["sessions"],{"00700":["2025-01-02"],"09988":None})
        self.assertEqual(keys(replace(request,asset_class="index"),[dict(code="00700")]),{})
        self.assertEqual(keys(daily(),[dict(code="private",date="2025-01-02")]),{})

    def test_tampered_membership_never_becomes_a_report_or_an_empty_success(self):
        self.use("selected")
        self.files.create("local","chat","report",files.SourceDeliveryTests.spec())
        for statement in ("UPDATE data_source_uses SET fields_json='[\"close\"]'",
                          "UPDATE data_source_uses SET reference_json='{'",
                          "UPDATE data_source_adoptions SET execution_id='wrong'"):
            with self.subTest(statement=statement),self.store.transaction():
                self.db.execute("SAVEPOINT damage")
                try:
                    self.db.execute(statement)
                    result=self.read()
                    self.assertTrue(result["incomplete"],result)
                    self.assertEqual(result["items"],[])
                finally:
                    self.db.execute("ROLLBACK TO damage")
                    self.db.execute("RELEASE damage")


class MandateRevisionImpact(CheckFixture):
    def technical(self, *, capped=False):
        now = datetime.now(timezone(timedelta(hours=8))).date()
        days = [(now-timedelta(days=d)).isoformat() for d in range(132,0,-1)]
        calendar(self.registry,days,"owner",grant_default=False)
        self.store.source_gateway.completed_cutoff = lambda:days[-1]
        class Verified(Synthetic):
            def fetch(self,request,config):
                return replace(super().fetch(request,config),volume_verified=True,
                               volume_unit="share",volume_unit_evidence="synthetic")
        provider = Verified(self.registry,read=lambda req,_:[
            dict(bar(day,10+i/100),volume=1234,amount=None if day==days[-3] else 0 if day==days[-2] else 5000)
            for i,day in enumerate(req.expected_sessions)])
        cid = self.account("技术指标日线","baostock")
        if capped:
            from test_source_agreements import RIGHTS
            self.update(cid,scope=dict(rights=RIGHTS,max_days=365))
            backup = self.account("备用日线","baostock")
        mid = self.create("技术指标跟踪",scope={"operation":"market_technical","exchange":"SSE",
            "entity_id":"SEC:CN:A:600519"},rule={"mode":"condition","condition":{
                "type":"numeric","metric":"rsi_14","operator":"<","threshold":30}})
        target = self.target(mid)
        choices = [self.selection({"needs":[n]},cid if n["capability"]=="daily_ohlcv" else self.a)[0]
                   for n in target["needs"] if n["required"]]
        if capped:
            need = next(n for n in target["needs"] if n["capability"]=="daily_ohlcv")
            self.assertTrue(next(r for r in need["options"] if r["connection_id"]==cid)["available"])
            item = next(v for v in choices if v["key"]==need["key"])
            item.update(backup=self.selection({"needs":[need]},backup)[0]["primary"],fallback_on=["inactive"])
        self.apply(self.preview("bind",target=target["key"],version=target["version"],bindings=choices))
        return days,cid,mid,provider

    def test_check_actual_window_not_the_undated_agreement_or_a_faulty_fallback(self):
        from huohuo.data_plane import ProviderUnavailableError
        from huohuo.data_plane.approved_execution import execution
        from huohuo.data_plane.agreement_targets import lookup
        from test_source_agreements import RIGHTS
        days,cid,mid,provider = self.technical(capped=True)
        self.assertEqual(self.target(mid)["status"],"ready")
        self.assertEqual(self.discover()["status"],"ok")
        self.assertEqual([(r.connection_ids[0],len(r.expected_sessions)) for r,_ in provider.calls],[(cid,120)])
        self.update(cid,scope=dict(rights=RIGHTS,max_days=30))
        gateway = self.store.source_gateway
        for window in ({},dict(start_date=days[-31],end_date=days[-1])):
            with execution(gateway,lookup(self.registry,"owner","mandate/"+mid)) as run:
                with self.assertRaises(ProviderUnavailableError):
                    run.fetch(DataRequest("daily_ohlcv","600519",principal="owner",adjustment="qfq",**window))
        self.assertEqual(len(provider.calls),1)

    def test_partial_amount_excludes_only_the_missing_day_and_keeps_zero(self):
        days,cid,mid,_ = self.technical()
        self.assertEqual(self.discover()["status"],"ok")
        query = dict(connection_id=cid,market="CN",symbol="600519",field="amount")
        self.assertEqual(self.api("revision",trade_date=days[-3],**query)["total"],0)
        result = self.api("revision",trade_date=days[-2],**query)
        self.assertEqual(ids(result,"mandate"),{mid})
        self.assertEqual(result["items"][0]["roles"],["value"])
        self.assertEqual(ids(self.api("revision",trade_date=days[-3],**dict(query,field="close")),"mandate"),{mid})

    def test_technical_mandate_accepts_the_series_but_not_unrelated_days(self):
        days,cid,mid,_ = self.technical()
        self.assertEqual(self.discover()["status"],"ok")
        query = dict(connection_id=cid,market="CN",symbol="600519",field="volume")
        actual = self.api("revision",trade_date=days[-1],**query)
        self.assertEqual(ids(actual,"mandate"),{mid},actual)
        self.assertEqual(actual["items"][0]["status"],"used")
        self.assertEqual(self.api("revision",trade_date=days[0],**query)["total"],0)
        # Scenario 34: exercise the typed filter receipt separately from the
        # genuine trigger above. This does not invent a new alert type.
        from huohuo.data_plane.approved_execution import execution
        from huohuo.data_plane.agreement_targets import lookup
        gateway=self.store.source_gateway
        target=lookup(self.registry,"owner","mandate/"+mid)
        old="2025-12-08"
        with execution(gateway,target) as run:
            reply=run.fetch(DataRequest("daily_ohlcv","600519",principal="owner",adjustment="qfq",
                start_date=old,end_date=old,expected_sessions=(old,),strict_window=True))
            passed=reply.records[0]["volume"]>1000
            with self.store.transaction():
                gateway.ledger.bind("owner",target.key,"condition","filter-1",[reply.provenance],
                                    {"passed":passed},role="filter",fields=("volume",))
        hit=self.api("revision",trade_date=old,source_version=reply.provenance["result_digest"][:16],**query)
        self.assertEqual(ids(hit,"mandate"),{mid})
        self.assertEqual(hit["items"][0]["roles"],["filter"])
        self.assertEqual(self.api("revision",trade_date=old,**dict(query,field="close"))["total"],0)

    def test_actual_mandate_is_found_once_after_restart_and_only_for_its_inputs(self):
        mid=self.create()
        self.bind(mid,self.a)
        self.discover(95)
        self.complete(self.claim())
        self.restart()
        day=datetime.now(timezone(timedelta(hours=8))).date().isoformat()
        query=dict(connection_id=self.a,market="CN",symbol="600519",trade_date=day)
        actual=self.api("revision",field="price",**query)
        self.assertEqual(ids(actual,"mandate"),{mid},actual)
        self.assertEqual(actual["items"][0]["name"],"到价时提醒")
        self.assertNotIn("到价时提醒",str(self.api("revision_chat",field="price",**query)))
        self.assertEqual(actual["total"],1,actual)
        self.assertEqual(self.api("revision",field="volume",**query)["total"],0)
        self.assertEqual(self.api("revision",field="price",**dict(query,symbol="600518"))["total"],0)
        self.assertNotIn("never-save",str(actual))
