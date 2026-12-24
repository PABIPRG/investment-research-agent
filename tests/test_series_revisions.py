"""A correction follows the actual rows used by a tool, calculation or published table."""
from dataclasses import replace
from datetime import date, timedelta
import json
from unittest.mock import Mock, patch

from huohuo.data_plane import AkShareProvider
from huohuo.data_plane.agreements import command
from huohuo.deliverables.service import Deliverables
from huohuo.market.service import MarketData
from huohuo.research_partner.market_bridge import MarketBridge
from source_fixtures import calendar, grant
from test_listed_prices import RIGHTS, bar, block, rule
from test_listed_research import ListedCase
from test_source_gateway import Synthetic, bar as cn_bar
from test_source_batch import BatchCase
import test_source_delivery as delivery


class SeriesImpact(ListedCase):
    def setUp(self):
        super().setUp()
        self.files = Deliverables(self.path.parent/"files",
            lambda p,s,k:json.loads(self.store.repositories.tools.result(p,s,k)[0]),
            ledger=self.gateway.ledger)
        self.rights = dict(RIGHTS,report="allow",raw_export="allow",retain="allow")

    def read(self,code,day="2026-12-22",field="close",source="sina_tencent",action="revision"):
        return command(self.reg,"local",dict(action=action,connection_id=source,
            market="HKEX" if len(code)==5 else "BSE",symbol=code,trade_date=day,field=field),
            deliverables=self.files)

    def test_cross_market_batch_does_not_adopt_the_discarded_rows_or_other_counters(self):
        self.change("sina_tencent","grant",scope={"rules":[rule(m,"daily_ohlcv",**self.rights)
                                                           for m in ("BSE","HKEX")]})
        selected = self.choose("帮我看贝特瑞和腾讯控股两只股票","贝特瑞","腾讯控股")
        def prices(url,params=None,**kw):
            symbol = params["param"].split(",")[0]
            days = ("17","18","21","22") if symbol.startswith("hk") else ("17","21","22")
            return block(symbol,[bar("2026-12-"+day) for day in days])
        self.prices.side_effect = prices
        result = self.bridge.run("local","chat","list","research_batch",dict(
            confirmation_ids=list(selected.values()),days=30,queries=["quote_history"]))
        self.assertEqual([len(r["records"]) for r in result["data"]["records"]],[3,3])
        report = self.files.create("local","chat","publish",delivery.SourceDeliveryTests.spec())
        self.assertTrue(self.files.download("local",report["id"],"file")[1])
        for code in ("00700","920185"):
            for action in ("revision","revision_chat"):
                found = self.read(code,action=action)
                self.assertEqual(found["used"],2,found)
                self.assertFalse(found["incomplete"])
                self.assertEqual({r["id"] for r in found["items"]},{report["id"],result["evidence_id"]})
        self.assertEqual(self.read("920185","2026-12-17")["used"],2)
        self.assertEqual(self.read("00700","2026-12-17")["total"],0)
        self.assertEqual(self.read("920185","2026-12-18")["total"],0)
        self.assertEqual(self.read("80700")["total"],0)
        self.assertEqual(self.read("00700",field="price")["total"],0)
        self.assertEqual(self.prices.call_count,2)
        # Adoption metadata cannot turn the batch's nested rows into raw export rights.
        stored = json.loads(self.store.repositories.tools.result("local","chat",result["evidence_id"])[0])
        self.assertNotIn("close",stored["data"]["records"][0])
        self.change("sina_tencent","pause",enabled=False)
        revoked = self.read("00700")
        self.assertEqual((revoked["incomplete"],revoked["total"]),(True,0))

    def test_hk_summary_and_limited_raw_download_have_different_inputs(self):
        dates = ["2026-11-20","2026-12-18","2026-12-21","2026-12-22"]
        reader = Mock(return_value={"records":[dict(date=d,open=380,high=410,low=340,
                        close=None if d==dates[1] else 362.57,volume=5000) for d in dates]})
        self.reg.register(AkShareProvider(caller=reader))
        self.change("akshare","hk",scope={"rules":[rule("HKEX","hk_quote",**self.rights)]})
        cid = self.choose("看看股票00700","00700")["00700"]
        data = self.run_tool("overseas_quote_lookup",cid,market="港股",code="00700",days=10,limit=1)
        self.assertEqual(data["data"]["summary"]["points"],2)
        self.assertEqual(len(data["data"]["records"]),1)
        eid = data["evidence_id"]
        analysis = self.files.create("local","chat","publish",delivery.SourceDeliveryTests.spec())
        table = delivery.SourceDeliveryTests.raw(eid)
        table["tables"][0]["records_path"] = ["data","records"]
        raw = self.files.create("local","chat","raw",table)
        self.assertIn(b"362.57",self.files.download("local",raw["id"],"file")[1])
        for action in ("revision","revision_chat"):
            def read(day,field="close",code="00700"):
                return self.read(code,day,field,source="akshare",action=action)
            self.assertEqual(read(dates[-1])["used"],3)
            self.assertEqual(read(dates[-1],"open")["used"],2)
            older = read(dates[-2])
            self.assertEqual({r["id"] for r in older["items"]},{eid,analysis["id"]})
            self.assertTrue(all(r["roles"]==["calculation"] for r in older["items"]))
            self.assertEqual(read(dates[-2],"open")["total"],0)
            self.assertEqual(read(dates[0])["total"],0)
            self.assertEqual(read(dates[1])["total"],0)
            self.assertEqual(read(dates[-1],code="80700")["total"],0)
        self.assertEqual(self.read("00700")["total"],0)
        self.assertEqual(reader.call_count,1)

    def test_old_hk_call_needs_a_readable_counter_before_reporting_possible_use(self):
        reader = Mock(return_value={"records":[dict(date="2026-12-22",close=362.57)]})
        self.reg.register(AkShareProvider(caller=reader))
        self.change("akshare","hk",scope={"rules":[rule("HKEX","hk_quote",**self.rights)]})
        cid = self.choose("看看股票00700","00700")["00700"]
        data = self.run_tool("overseas_quote_lookup",cid,market="港股",code="00700",days=10)
        ledger = self.gateway.ledger
        [row] = ledger.rows("local","tool",data["evidence_id"])
        old = {k:v for k,v in json.loads(row["reference_json"]).items()
               if k not in {"sessions","market_fields","field_days","summary_close_days","display_days"}}
        with self.store.transaction():
            ledger.adopt("local",old)
            ledger.bind("local","chat","tool","old",[old],{"status":"ok","data":{}})
        with patch.object(self.store.repositories.tools,"request",return_value=('{"code":"00700"}',)):
            self.assertEqual(self.read("00700",source="akshare")["possible"],1)
            self.assertEqual(self.read("80700",source="akshare")["total"],0)
        for missing in (None, ("[]",), ("{}",)):
            with patch.object(self.store.repositories.tools,"request",return_value=missing):
                result = self.read("80700",source="akshare")
                self.assertTrue(result["incomplete"])
                self.assertEqual(result["total"],0)


class ResearchImpact(BatchCase):
    def test_only_successful_quotes_count_in_a_mixed_batch(self):
        self.gateway.max_requests = 18
        result = self.call("mixed")
        quotes = [r for r in result["data"]["records"] if r["query"]=="quote_history"]
        self.assertEqual(len(quotes),7)
        self.assertEqual(quotes[-1]["status"],"pending")
        day = quotes[0]["records"][0]["date"]
        for row in quotes:
            found = command(self.reg,"local",dict(action="revision",connection_id="baostock",
                market="CN",symbol=row["code"],trade_date=day,field="close"))
            self.assertEqual(found["used"],int(row["status"]=="ok"))
        self.assertEqual(len(self.answers),18)

    def test_technical_chat_distinguishes_calculation_and_display_by_day(self):
        days = [(date(2026,12,22)-timedelta(days=i)).isoformat() for i in range(29,-1,-1)]
        calendar(self.reg,days,"local")
        grant(self.reg,"baostock","local")
        self.gateway.completed_cutoff = lambda:days[-1]
        class Verified(Synthetic):
            def fetch(self,request,config):
                return replace(super().fetch(request,config),volume_verified=True,
                               volume_unit="share",volume_unit_evidence="synthetic")
        Verified(self.reg,read=lambda req,_:[dict(cn_bar(d,15+i/15),volume=100,
                 amount=None if d==days[-3] else 0 if d==days[-2] else 3000) for i,d in enumerate(days)])
        bridge = MarketBridge(self.repo,self.confirmations,MarketData(gateway=self.gateway,principal="local"))
        data = bridge.run("local","chat","technical",dict(operation="technical",confirmation_id="cid0",lookback=30))
        self.assertIsNone(data["data"]["bars"][-3]["amount"])
        def roles(d,field):
            found = command(self.reg,"local",dict(action="revision",connection_id="baostock",
                market="CN",symbol="600010",trade_date=d,field=field))
            return [r["roles"] for r in found["items"]]
        self.assertEqual(roles(days[-3],"amount"),[])
        self.assertEqual(roles(days[-2],"amount"),[["value"]])
        self.assertEqual(roles(days[-2],"open"),[["value"]])
        self.assertEqual(roles(days[-3],"close"),[["calculation"]])
        self.assertEqual(roles(days[-3],"volume"),[["calculation"]])
