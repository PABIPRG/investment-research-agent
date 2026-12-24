"""One bounded request, individual confirmations, 21 acquisition outcomes, same session budget."""
import json
from datetime import date
from unittest.mock import Mock

from huohuo.contracts import Invalid
from huohuo.data_plane import DataGateway, DataResponse
from huohuo.execution import Repository
from huohuo.research_entities.tool_bridge import ResearchToolBridge, IsolatedToolContext
from test_source_connections import SourceCase
from test_source_gateway import Synthetic,bar


class BatchCase(SourceCase):
    def setUp(self):
        super().setUp()
        self.subjects = [dict(confirmation_id="cid"+str(i),entity_id="SEC:CN:A:"+str(600010+i),
            entity_type_code="ENTITY_01_01",label="合成"+str(i),identifiers={"exchange":"SSE"}) for i in range(7)]
        self.confirmations = Mock()
        self.confirmations.current.return_value = self.subjects
        self.confirmations.validate.side_effect = lambda p,s,c,e:next(x for x in self.subjects if x["confirmation_id"]==c)
        self.repo = Repository.__new__(Repository)
        self.repo.core_store = self.store
        self.repo.clock = lambda:self.now
        self.bridge = ResearchToolBridge(self.repo,self.confirmations)
        self.gateway = DataGateway(self.reg)
        self.bridge.data_plane_gateway = self.gateway
        self.answers = []
        def read(req,config):
            self.answers.append((req.symbol,req.capability))
            if req.capability == "daily_ohlcv":
                return [bar(req.end_date)]
            if req.capability == "announcements":
                return []
            return [{"选项":"每股指标","指标":"净利润","20260930":51.2,"20260630":48.9}]
        for adapter in ("baostock","cninfo","akshare"):
            Synthetic(self.reg,adapter,read)
            self.change(adapter,"grant-"+adapter,scope={"rights":{
                k:"allow" for k in ("query","batch","evidence","session","model","report")}})
            self.gateway.limiter.configure(adapter,1000,100)
        self.params = {"confirmation_ids":[s["confirmation_id"] for s in self.subjects],
                       "queries":["quote_history","announcement_search","financials_lookup"]}

    def call(self,key,**values):
        return self.bridge.run("local","chat",key,"research_batch",{**self.params,**values})


class BatchTests(BatchCase):
    def test_21_outcomes_and_replay_without_reacquisition(self):
        result = self.call("first")
        self.assertEqual(len(set(self.answers)),21)
        self.assertEqual(len(result["data"]["records"]),21)
        self.assertEqual(result["data"]["pending"],0)
        self.assertEqual(sum(1 for r in result["data"]["records"] if r["status"]=="empty"),7)
        self.assertEqual(self.db.execute("select count(*) from research_tool_calls").fetchone()[0],1)
        self.assertTrue(self.call("first")["replayed"])
        self.assertEqual(len(self.answers),21)
        self.assertNotIn("51.2",str([tuple(r) for r in self.db.execute("select * from research_tool_calls")]))
        self.change("cninfo","pause-1",enabled=False)
        self.assertEqual(self.call("first")["status"],"unavailable")
        self.assertEqual(len(self.answers),21)

    def test_20_budget_marks_one_pending_without_shortening_and_session_still_limited(self):
        self.gateway.max_requests = 20
        result = self.call("budget")
        self.assertEqual(len(self.answers),20)
        self.assertEqual(result["data"]["pending"],1)
        self.assertEqual(result["data"]["records"][-1]["status"],"pending")
        self.assertEqual(result["data"]["records"][-1]["code"],"600016")
        for i in range(19):
            self.db.execute("insert into research_tool_calls values(?,?,?,?,?,?,?,?,?)",
                            (str(i),"local","chat",str(i),"test","test","{}",None,self.now))
        with self.assertRaises(Invalid):
            self.call("overflow")
        self.assertEqual(len(self.answers),20)

    def test_forged_account_duplicate_id_and_wrong_session_are_rejected_before_any_request(self):
        for fields in [{"profile":"enterprise:a"},{"upstream":"sina"},{"url":"http://localhost"},
                       {"confirmation_ids":["cid0","kid"]},{"confirmation_ids":["cid0","cid0"]},
                       {"queries":["quote_history","url"]}]:
            with self.assertRaises(Invalid):
                self.call("invalid",**fields)
        self.assertFalse(self.answers)

    def test_unknown_batch_grant_means_no_external_calls(self):
        for cid in ("baostock","cninfo","akshare"):
            self.change(cid,"unknown-"+cid,scope={"rights":{"model":"allow","evidence":"allow","session":"allow"}})
        result = self.call("limited")
        self.assertFalse(self.answers)
        self.assertEqual(result["status"],"unavailable")
