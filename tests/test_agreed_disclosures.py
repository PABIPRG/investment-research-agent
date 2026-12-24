"""Explicit announcement mandates use verified listing changes, not headline or relay counts."""
import json
from copy import deepcopy
from datetime import datetime,timedelta,timezone
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.data_plane import DataResponse
from huohuo.research_partner.market_sources import validate_market_document
from test_source_agreements import Agreements, RIGHTS
from test_market_integration import SCOPE


def filing(key,title,when):
    return {"代码":"600519","公告标题":title,"公告时间":when,"announcementId":key,
            "公告链接":"https://www.cninfo.com.cn/new/disclosure/detail?stockCode=600519&orgId=unit1&announcementId="+key,
            "raw":"UNNECESSARY-SUPPLIER-BODY"}


class FilingChecks(Agreements):
    def setUp(self):
        super().setUp()
        self.db = self.store._connect()
        self.main = self.account("清单主用","cninfo")
        self.extra = self.account("清单转发","akshare")
        self.scope = {**SCOPE,"operation":"announcements"}
        self.calls = []
        self.fail_main = False
        self.when = (datetime.now(timezone.utc)-timedelta(hours=5)).replace(microsecond=0).isoformat()
        self.base = filing("1","关于定向增发的提示性公告",self.when)
        self.corrected = {**filing("2","关于定向增发的更正公告",
            (datetime.now(timezone.utc)-timedelta(hours=2)).isoformat()),"corrects_announcement_id":"1"}
        self.rows = [self.base]
        class Source:
            def __init__(this,name):
                this.meta = self.registry.get_meta(name)
            def fetch(this,req,config):
                cid, = req.connection_ids
                self.calls.append(cid)
                if self.fail_main and cid==self.main:
                    raise TimeoutError()
                return DataResponse(this.meta.provider_id,this.meta.tier,req.capability,deepcopy(self.rows),
                                    symbol=req.symbol,source_endpoint="cninfo:announcements",raw_meta={"complete": True})
        self.registry.register(Source("cninfo"))
        self.registry.register(Source("akshare"))

    def start(self):
        mid = self.create("关注公司发布的更正公告",scope=self.scope,
            rule={"mode":"condition","condition":{"type":"semantic","claim":"公司发布更正公告"}})
        self.bind(mid,self.main,self.extra)
        return mid

    def discover(self):
        self.db.execute("UPDATE source_checks SET checked_at=checked_at-3600")
        return self.core.sources.discover()

    def heads(self):
        return [json.loads(r[0]) for r in self.db.execute(
            "SELECT document FROM source_versions WHERE source='announcements' ORDER BY rowid")]

    def test_same_disclosure_via_two_channels_one_version_but_actual_correction_is_a_new_event(self):
        mid = self.start()
        self.assertTrue(self.discover()["changed"])
        self.fail_main = True
        # Publication id and issuer are stable across ordering, retries and tracking parameters.
        other = dict(self.base,公告链接=self.base["公告链接"]+"&from=secondary")
        self.rows = [other,self.base]
        self.assertFalse(self.discover()["changed"])
        self.assertEqual(self.calls,[self.main,self.main,self.extra])
        self.rows = [self.corrected,other,self.base]
        self.assertTrue(self.discover()["changed"])
        self.fail_main = False
        self.rows.reverse()
        self.assertFalse(self.discover()["changed"])
        self.assertFalse(self.discover()["changed"])
        first,second = self.heads()
        self.assertEqual(len(first["values"]["items"]),1)
        self.assertEqual(len(second["values"]["items"]),2)
        self.assertNotIn("UNNECESSARY",str(second))
        self.assertNotIn("secondary",str(second))
        self.assertEqual(second["values"]["items"][0]["corrects_announcement_id"],"1")
        self.assertEqual(second["values"]["issuer"],"unit1")
        self.assertEqual(len(self.core.get("owner",mid)["sources"]),2)
        channels = self.db.execute("SELECT connection_id FROM data_source_uses WHERE kind='source_event'").fetchall()
        self.assertCountEqual([r[0] for r in channels],[self.main,self.extra])
        self.rows = [self.base]
        self.assertFalse(self.discover().get("changed"))
        self.assertEqual(len(self.heads()),2)
        self.rows = [self.corrected,other]
        self.assertFalse(self.discover().get("changed"))
        self.assertEqual(len(self.heads()),2)

    def test_existing_head_requires_original_event_inputs(self):
        self.start()
        self.assertTrue(self.discover()["changed"])
        self.db.execute("DELETE FROM data_source_uses WHERE kind='source_event'")
        self.rows.append(self.corrected)
        self.assertEqual(self.discover()["status"],"unavailable")
        self.assertEqual(len(self.heads()),1)

    def test_unverified_publication_no_research_event_or_fake_empty_title(self):
        self.start()
        for row in (dict(self.base,公告时间=self.when[:10]),dict(self.base,公告链接="https://example.invalid/1"),
                    dict(self.base,公告链接=self.base["公告链接"].replace("unit1","")),
                    dict(self.base,公告时间=(datetime.now(timezone.utc)+timedelta(minutes=10)).isoformat())):
            self.rows = [row]
            self.assertEqual(self.discover()["status"],"unavailable")
        self.assertFalse(self.heads())
        self.assertFalse(self.db.execute("SELECT 1 FROM notification_queue").fetchone())

    def test_atomic_rollback_retries_and_tamper_protection(self):
        self.start()
        with patch.object(self.store.source_gateway.ledger,"bind",side_effect=Invalid("关联失败")):
            self.assertEqual(self.discover()["status"],"unavailable")
        self.assertFalse(self.heads())
        self.assertTrue(self.discover()["changed"])
        self.assertFalse(self.discover()["changed"])
        [doc] = self.heads()
        validate_market_document(doc,self.scope)
        doc["values"]["items"][0]["title"] = "伪造更正"
        with self.assertRaises(Invalid):
            validate_market_document(doc,self.scope)

    def test_no_retention_no_active_mandate(self):
        self.update(self.main,scope={"rights":{**RIGHTS,"retain":"deny"}})
        mid = self.create("关注更正",scope=self.scope,
            rule={"mode":"condition","condition":{"type":"semantic","claim":"更正公告"}})
        target = self.target(mid)
        self.api("preview",409,operation="bind",session_id="web",target=target["key"],version=target["version"],
                 bindings=self.selection(target,self.main))
        self.assertFalse(self.discover()["checked"])
        self.assertFalse(self.calls)

    def complete(self, *, baseline):
        from test_agreed_execution import Checks
        self.core.tick()
        job = Checks.claim(self)
        self.assertTrue(job,"没有可执行的公告研究")
        self.assertEqual("baseline_review" in job["question"],baseline)
        aid = job["attempt_id"]
        code,ev = self.call("/attempts/"+aid+"/research",{},job["lease_token"])
        self.assertEqual(code,200,ev)
        refs = [ev["evidence_id"]]
        body = dict(status="succeeded",execution_id=job["execution_id"],scope=job["scope"],
                    summary="已核对公告",evidence_ids=refs)
        if not baseline:
            self.assertIn(self.base["公告标题"],job["question"])
            self.assertEqual(ev["values"]["items"][0]["announcement_id"],"2")
            body["judgements"] = {"公司发布更正公告":{
                "judgement":"met","confidence":1.0,"reason":"标题为更正公告","evidence_refs":refs}}
        status,result = self.call("/worker/attempts/"+aid+"/finish",body,"worker-secret",
                                  {"X-Attempt-Token":job["lease_token"]})
        self.assertEqual(status,200,result)
        self.core.tick()

    def test_actual_baseline_then_correction_checked_again_at_app_delivery(self):
        from test_agreed_execution import Checks
        self.core.notifications.save("owner",dict(expected_revision=0,enabled=True,channels=["app"],
                                                    timezone="Asia/Shanghai",quiet_hours=None))
        mid = self.start()
        self.complete(baseline=True)
        self.assertFalse(self.discover()["changed"])
        self.rows.append(self.corrected)
        self.assertTrue(self.discover()["changed"])
        self.complete(baseline=False)
        self.assertFalse(self.discover()["changed"])
        self.core.tick()
        self.assertFalse(Checks.claim(self))
        self.assertEqual([r[0] for r in self.db.execute(
            "SELECT status FROM notification_queue WHERE mandate_id=?",(mid,))],["delivered"])
        self.assertTrue(self.core.notifications.in_app("owner")["items"])
        self.update(self.main,enabled=False)
        self.assertFalse([r for r in self.core.notifications.in_app("owner")["items"]
                          if r["kind"]=="mandate"])
        [notice] = [r for r in self.core.notifications.list("owner")["items"] if r["kind"]=="mandate"]
        self.assertEqual(notice["status"],"delivered")
        self.assertEqual(notice["source_status"],"unavailable")

    def test_missing_original_cannot_be_reconstructed_from_a_summary(self):
        from test_agreed_execution import Checks
        self.start()
        self.complete(baseline=True)
        self.db.execute("DELETE FROM evidence")
        self.rows.append(self.corrected)
        self.assertEqual(self.discover()["status"],"unavailable")
        self.core.tick()
        self.assertFalse(Checks.claim(self))
        self.assertFalse(self.heads())

    def test_mandate_chat_cannot_export_a_restricted_read_with_an_unrelated_allowed_id(self):
        self.update(self.extra,scope={"rights":{**RIGHTS,"report":"allow"}})
        public = self.create("独立允许交付的研究",scope=self.scope,rule={
            "mode":"condition","condition":{"type":"semantic","claim":"公告变更"}})
        self.bind(public,self.extra)
        self.complete(baseline=True)
        eid = self.core.get("owner",public)["evidence"][0]["evidence_id"]
        spec = dict(format="json",title="核对通知",content_kind="model_analysis",
                    evidence_ids=[eid],limitations="合成",tables=[dict(name="说明",
                    columns=[dict(key="status",label="状态",type="text")],rows=[{"status":"已核对"}])])
        restricted = self.start()
        self.complete(baseline=True)
        files = self.service.deliverables
        ledger = self.registry.store.source_gateway.ledger
        self.assertEqual(self.call("/mandates/"+restricted)[0],200)
        self.assertFalse(ledger.contexts("owner","unrelated"))
        self.assertTrue(files.create("owner","unrelated","one",spec)["id"])
        for session,path in (("detail","/mandates/"+restricted),("list","/mandates")):
            headers = {"X-Huohuo-Chat-Session":session}
            for _ in range(2):
                code, result = self.call(path,headers=headers)
                self.assertEqual(code,200,result)
            self.assertTrue(ledger.contexts("owner",session))
            with self.assertRaises(Invalid):
                files.create("owner",session,"two",spec)
        self.assertEqual(self.call("/mandates",headers={"X-Huohuo-Chat-Session":"x"*201})[0],400)

    def test_missing_original_removes_detail_from_all_mandate_aliases(self):
        mid = self.start()
        self.complete(baseline=True)
        self.rows.append(self.corrected)
        self.assertTrue(self.discover()["changed"])
        self.complete(baseline=False)
        self.db.execute("DELETE FROM evidence")
        path = "/mandates/"+mid
        code, view = self.call(path,headers={"X-Huohuo-Chat-Session":"past"})
        self.assertEqual(code,200)
        self.assertTrue(view["executions"])
        for item in view["executions"]:
            self.assertEqual(item["result"]["review_status"],"summary_only")
            self.assertEqual(item["result"]["summary"],"已核对公告")
        self.assertIsNone(view["baseline"])
        self.assertNotIn("structured_result_json",str(view))
        for suffix in ("","/summary","/history/research","/history/notifications"):
            code,item = self.call(path+suffix)
            self.assertEqual(code,200)
            self.assertNotIn("标题为更正公告",str(item))
            self.assertNotIn("evidence_ids",str(item))
        self.assertFalse([x for x in self.core.notifications.in_app("owner")["items"] if x["kind"]=="mandate"])
        ledger = self.registry.store.source_gateway.ledger
        saved = ledger.contexts("owner","past")
        self.assertTrue(saved)
        self.assertTrue(all(r["formula"]=="summary_only" for k in saved for r in ledger.rows("owner","context",k)))
