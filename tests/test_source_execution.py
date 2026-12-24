"""A completed research task can be cited without losing its attempt or its current grant."""
from storage_fixtures import raw_connection
import json
import unittest

import test_api as fixtures
from huohuo.contracts import Invalid
from source_fixtures import grant, quotes


class ResearchHistoryTests(unittest.TestCase):
    setUp = fixtures.ApiTests.setUp
    tearDown = fixtures.ApiTests.tearDown
    create = fixtures.ApiTests.create
    claim = fixtures.ApiTests.claim
    call = fixtures.ApiTests.call

    def complete(self, *, report=True, key="create", derived=False):
        if key=="create":
            quotes(self.service)
            if report:
                rights = ("model", "session", "evidence", "compute", "retain", "report")
                grant(self.service.data_plane_registry, "sina_tencent", "owner",
                      rights=(*rights,"derived") if derived else rights)
        status, self.job = self.call("/executions", dict(request_key=key,scope=fixtures.SCOPE,question="查看当前报价"))
        self.assertEqual(status,201,self.job)
        attempt = self.claim()
        self.attempt = attempt["attempt_id"]
        status, row = self.call(f"/attempts/{self.attempt}/research", {}, attempt["lease_token"])
        self.assertEqual(status, 200, row)
        self.eid = row["evidence_id"]
        body = dict(status="succeeded", execution_id=self.job["execution_id"], scope=fixtures.SCOPE,
                    evidence_ids=[self.eid], summary="合成研究已完成")
        status, _ = self.call(f"/worker/attempts/{self.attempt}/finish", body, "worker-secret",
                              {"X-Attempt-Token":attempt["lease_token"]})
        self.assertEqual(status, 200)
        self.spec = dict(format="json", title="核对研究", content_kind="model_analysis",
                         evidence_ids=[self.eid], limitations="合成数据",
                         tables=[dict(name="说明", columns=[dict(key="state", label="状态", type="text")],
                                      rows=[{"state":"已完成"}])])
        self.files = self.service.deliverables
        self.ledger = self.service.data_plane_gateway.ledger

    def test_completed_receipt_preserves_program_ids_and_revocation(self):
        self.complete()
        out = self.files.create("owner", "chat", "report", self.spec)
        note = json.loads(self.files.download("owner", out["id"], "metadata")[1])
        self.assertEqual(note["content_upstreams"], ["sina"])
        self.assertEqual(note["sources"][self.eid], {
            "status":"ok", "execution_id":self.job["execution_id"], "attempt_id":self.attempt,
            "attempt_status":"succeeded", "content_upstreams":["sina"]})
        self.assertNotIn("12.1", json.dumps(note["sources"]))
        with self.assertRaises(Invalid):
            self.files.create("other", "chat", "stolen", self.spec)
        connections = self.service.data_plane_registry.connections
        connections.command("owner", dict(action="update", request_id="stop-after-research",
            connection_id="sina_tencent", enabled=False,
            expected_revision=connections.get("owner","sina_tencent").revision))
        for part in ("metadata","file"):
            with self.assertRaises(Invalid):
                self.files.download("owner", out["id"], part)
        self.assertIsNone(self.call("/executions/"+self.job["execution_id"])[1]["result"])

    def test_get_list_and_evidence_add_context_without_authorizing_export(self):
        self.complete(report=False)
        path = "/executions/" + self.job["execution_id"]
        self.assertEqual(self.call(path)[0],200)
        self.assertFalse(self.ledger.contexts("owner","chat"))
        for endpoint, session in ((path,"chat"),("/executions","list"),(path+"/evidence","proof")):
            for _ in range(2):
                self.assertEqual(self.call(endpoint,headers={"X-Huohuo-Chat-Session":session})[0],200)
            self.assertEqual(len(self.ledger.contexts("owner",session)),1)
            with self.assertRaises(Invalid):
                self.files.create("owner",session,"denied",self.spec)
        self.assertEqual(self.call(path,headers={"X-Huohuo-Chat-Session":"x"*201})[0],400)

    def test_changed_completed_result_is_not_an_admissible_source(self):
        self.complete()
        with raw_connection(self.service.repo, write=True) as db:
            db.execute("UPDATE executions SET result=json_set(result,'$.summary','变更') WHERE id=?",
                       (self.job["execution_id"],))
        with self.assertRaises(Invalid):
            self.files.create("owner","chat","tampered",self.spec)

    def test_implicit_history_rechecks_the_original_even_without_reopening_it(self):
        self.complete(derived=True)
        path = "/executions/" + self.job["execution_id"]
        first,original = self.eid,self.spec
        for session,url in (("seen",path),("proof",path+"/evidence")):
            self.assertEqual(self.call(url,headers={"X-Huohuo-Chat-Session":session})[0],200)
            self.assertEqual(len(self.ledger.contexts("owner",session)),1)
        self.complete(key="independent")
        self.assertNotEqual(first,self.eid)
        reports = [self.files.create("owner",s,"before",spec) for s,spec in (
            ("seen",self.spec),("proof",self.spec),("explicit",original))]
        clean = self.files.create("owner","unrelated","before",self.spec)
        for report in reports:
            for part in ("file","metadata"):
                self.assertTrue(self.files.download("owner",report["id"],part)[1])
        with raw_connection(self.service.repo, write=True) as db:
            db.execute("DELETE FROM evidence WHERE id=?",(first,))
        for report in reports:
            for part in ("file","metadata"):
                with self.subTest(report=report["id"],part=part),self.assertRaises(Invalid):
                    self.files.download("owner",report["id"],part)
        for session in ("seen","proof"):
            with self.subTest(session=session),self.assertRaises(Invalid):
                self.files.create("owner",session,"after",self.spec)
        view = self.call(path,headers={"X-Huohuo-Chat-Session":"seen"})[1]
        self.assertEqual(view["result"]["review_status"],"summary_only")
        with self.assertRaises(Invalid):
            self.files.create("owner","seen","reopened",self.spec)
        for part in ("file","metadata"):
            self.assertTrue(self.files.download("owner",clean["id"],part)[1])
        self.files.create("owner","unrelated","after",self.spec)

    def test_legacy_context_digest_must_resolve_to_the_same_successful_attempt(self):
        from huohuo.execution import digest
        self.complete(derived=True)
        execution = self.job["execution_id"]
        result = self.call("/executions/"+execution)[1]["result"]
        refs = self.ledger.check("owner","execution",execution,("evidence",),result=result)
        with self.service.repo.session(write=True):
            for session,key in (("legacy",execution),("missing","unknown")):
                context = digest([session,"execution",key,self.attempt])
                self.ledger.bind("owner",session,"context",context,refs,result,formula="research_history")
        self.complete(key="second")
        with self.assertRaises(Invalid):
            self.files.create("owner","missing","new",self.spec)
        valid = self.files.create("owner","legacy","before",self.spec)
        with raw_connection(self.service.repo, write=True) as db:
            db.execute("UPDATE attempts SET status='failed' WHERE execution_id=?",(execution,))
        with self.assertRaises(Invalid):
            self.files.download("owner",valid["id"],"metadata")

    def test_original_lost_during_render_does_not_publish_either_file(self):
        from unittest.mock import patch
        from huohuo.deliverables.service import render_file
        self.complete(derived=True)
        first = self.eid
        self.call("/executions/"+self.job["execution_id"],headers={"X-Huohuo-Chat-Session":"seen"})
        self.complete(key="other")
        def render(*args):
            with raw_connection(self.service.repo, write=True) as db:
                db.execute("DELETE FROM evidence WHERE id=?",(first,))
            return render_file(*args)
        with patch("huohuo.deliverables.service.render_file",side_effect=render) as attempted:
            with self.assertRaises(Invalid):
                self.files.create("owner","seen","interrupted",self.spec)
            attempted.assert_called_once()
        self.assertFalse(list(self.files.root.iterdir()))

    def test_missing_evidence_leaves_only_the_approved_summary_and_never_fetches_a_replacement(self):
        from unittest.mock import patch
        self.complete()
        path = "/executions/"+self.job["execution_id"]
        with raw_connection(self.service.repo, write=True) as db:
            db.execute("DELETE FROM evidence WHERE id=?",(self.eid,))
        with patch.object(self.service.mandates.store.source_gateway,"fetch",side_effect=AssertionError("不能补造历史")):
            for headers in ({},{"X-Huohuo-Chat-Session":"chat"}):
                code,view = self.call(path,headers=headers)
                self.assertEqual(code,200)
                self.assertEqual(view["result"]["summary"],"合成研究已完成")
                self.assertEqual(view["result"]["review_status"],"summary_only")
                self.assertIn("无法完整复核",view["result"]["review_note"])
                self.assertNotIn("evidence_ids",view["result"])
        with self.assertRaises(Invalid):
            self.files.create("owner","chat","absent",self.spec)
