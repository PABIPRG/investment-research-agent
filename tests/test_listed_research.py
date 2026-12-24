"""Real confirmation, gateway and evidence path. The only fakes are public source responses."""
from datetime import date, datetime
from unittest.mock import Mock, patch

from huohuo.contracts import Invalid
from huohuo.data_plane import AkShareProvider, CninfoProvider, DataGateway, SinaTencentProvider
from huohuo.data_plane.providers.directory import DirectoryProvider
from huohuo.execution import Repository
from huohuo.research_entities import security_search as search
from huohuo.research_entities.confirmation import EntityConfirmation
from huohuo.research_entities.tool_bridge import ResearchToolBridge, IsolatedToolContext
from test_batch_stock_confirmation import exchange_rows
from test_listed_disclosures import cn_item, hk_items, notice, payload
from test_listed_prices import rule, block, bar, quote
from test_source_connections import SourceCase


class ListedCase(SourceCase):
    def setUp(self):
        super().setUp()
        self.now = datetime.fromisoformat("2026-12-22T20:00:00+08:00").timestamp()
        self.repo = Repository.__new__(Repository)
        self.repo.core_store = self.store
        self.repo.clock = lambda: self.now
        self.gateway = DataGateway(self.reg)
        self.reg.register(DirectoryProvider())
        self.disclosures = Mock(side_effect=lambda arg: {"records":[notice(arg["kwargs"]["symbol"])]})
        for adapter, caps in ((SinaTencentProvider(),("daily_ohlcv","quote_snapshot")),
                              (CninfoProvider(caller=self.disclosures),("announcements",)),
                              (AkShareProvider(caller=Mock(return_value={"records":[]})),("financial_summary",))):
            self.reg.register(adapter)
            cid=adapter.meta.provider_id
            self.change(cid,"grant-"+cid,scope={"rules":[rule(m,c) for m in ("BSE","HKEX","CN") for c in caps]})
            self.gateway.limiter.configure(cid,1000,100)
        self.entities = EntityConfirmation(self.repo)
        self.entities.directory_gateway = self.gateway
        def factory(repo):
            ctx = IsolatedToolContext(repo)
            ctx.today = lambda:date(2026,12,22)
            return ctx
        self.bridge = ResearchToolBridge(self.repo,self.entities,context_factory=factory)
        self.bridge.data_plane_gateway = self.gateway
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        self.enterContext(search.identity_context(self.gateway,"local"))
        self.enterContext(patch("huohuo.research_entities.security_search.time.time",side_effect=lambda:self.now))
        self.enterContext(patch.object(search,"suggest",return_value=[]))
        self.enterContext(patch.object(search,"load_fund_catalog",return_value=[{"基金代码":"012111","基金简称":"测试基金"}]))
        self.enterContext(patch.object(search,"load_catalog",return_value=[
            {"code":"601088","name":"中国神华"},{"code":"002594","name":"比亚迪"},{"code":"600519","name":"贵州茅台"}]))
        self.exchange = self.enterContext(patch.object(search,"load_exchange_catalog",side_effect=self.directory))
        self.prices = self.enterContext(patch("huohuo.data_plane.providers.listed_prices._read",side_effect=self.quote))
        self.income = self.enterContext(patch("huohuo.data_plane.providers.statements._read",side_effect=self.statements))

    @staticmethod
    def directory(m):
        rows = exchange_rows(m)
        if m == "HKEX":
            rows.append(dict(code="01088",exchange="HKEX",kind="stock",name="CHINA SHENHUA",
                             attributes={"currency":"HKD","isin":"CNE1000002R0"}))
        return rows

    @staticmethod
    def quote(url, params=None, **kw):
        if params:
            name = params["param"].split(",")[0]
            return block(name, [bar("2026-12-22")])
        symbol = url.split("=")[-1]
        stamp = "2026/12/22 16:08:01" if symbol.startswith("hk") else "20261222150600"
        return 'v_'+symbol+'="'+"~".join(quote(symbol[2:],stamp))+'";'

    @staticmethod
    def statements(url, params):
        symbol = params["filter"].split('"')[1].partition('.')[0]
        return payload(hk_items(symbol) if len(symbol)==5 else [cn_item(symbol)])

    def choose(self, query, *codes):
        snap = self.entities.resolve("local","chat",query,list(codes) or None)
        choices={s["subject_id"]:s["primary_entity_id"] for s in snap["discussion_subjects"]}
        saved=self.entities.confirm("local","chat",snap["snapshot_id"],snap["version"],choices,"choose-"+snap["snapshot_id"])
        return {r["entity_id"].split(":")[-1]:r["confirmation_id"] for r in saved["confirmations"]}

    def run_tool(self, name, cid, key="run", **kwargs):
        return self.bridge.run("local","chat",key,name,dict(confirmation_id=cid,**kwargs))


class ListedResearch(ListedCase):
    def test_same_confirmation_only_for_its_own_counter_and_research(self):
        selected=self.choose("看看股票00700、81211、920185")
        for code in ("00700","81211","920185"):
            cid=selected[code]
            result=self.run_tool("quote_history",cid,code,days=1,include_reference=True)
            self.assertEqual(result["status"],"ok",result)
            data=result["data"]
            market="BSE" if len(code)==6 else "HKEX"
            self.assertEqual(data["reference"]["instrument_key"],market+":"+code)
            self.assertEqual(data["reference"]["currency"],"HKD" if code=="00700" else "CNY")
            self.assertEqual(data["adjust"],"none")
            self.assertEqual([r["market"] for r in result["data_sources"]],[market,market])
            with self.assertRaises(Invalid):
                self.run_tool("quote_history",cid,"foreign",code="01211")
            with self.assertRaises(Invalid):
                self.run_tool("company_profile",cid,"profile")
            for op in ("financials_lookup","announcement_document_lookup","announcement_search"):
                answer=self.run_tool(op,cid,op+code)
                self.assertEqual(answer["status"],"ok",answer)
                self.assertEqual(answer["data"]["code"],code)
                locator="01211" if code=="81211" else code
                self.assertEqual(answer["data"]["disclosure_code"],locator)
            self.assertTrue(self.run_tool("quote_history",cid,code,days=1,include_reference=True)["replayed"])
        self.assertEqual(self.prices.call_count,6)
        self.change("sina_tencent","revoke",enabled=False)
        self.assertEqual(self.run_tool("quote_history",cid,code,days=1,include_reference=True)["status"],"unavailable")
        self.assertEqual(self.prices.call_count,6)

    def test_independent_batch_keeps_available_members_and_prevents_unauthorized_http(self):
        selected=self.choose("帮我看贝特瑞和腾讯控股两只股票","贝特瑞","腾讯控股")
        self.change("sina_tencent","revoke-hk",scope={"rules":[rule("BSE","daily_ohlcv")]})
        result=self.bridge.run("local","chat","list","research_batch",
                dict(confirmation_ids=list(selected.values()),days=90,queries=["quote_history","announcement_search","financials_lookup"]))
        rows=result["data"]["records"]
        self.assertEqual(len(rows),6)
        self.assertEqual([(r["code"],r["query"]) for r in rows if r["status"]!="ok"],[("00700","quote_history")])
        self.assertEqual(self.prices.call_count,1)
        self.assertEqual({r["market"] for r in rows},{"HKEX","BSE"})
        self.assertFalse(result["data"]["complete"])
        self.assertNotIn("47317000000",self.db.execute("select result from research_tool_calls").fetchone()[0])

    def test_explicit_adjustment_cannot_silently_change_and_no_foreign_session(self):
        selected=self.choose("看看股票00700和920185")
        for code,cid in selected.items():
            with self.assertRaises(Invalid):
                self.run_tool("quote_history",cid,"qfq-"+code,adjust="qfq")
            with self.assertRaises(Invalid):
                self.bridge.run("local","other","bad","quote_history",dict(confirmation_id=cid))
        self.prices.assert_not_called()
