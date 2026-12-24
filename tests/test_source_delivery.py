"""A model cannot remove a dependency by omitting an evidence id. No supplier bodies in notes."""
import io
import json
import zipfile
from unittest.mock import patch

from huohuo.contracts import Invalid, canonical
from huohuo.data_plane import DataGateway, ProviderUnavailableError
from huohuo.deliverables.service import Deliverables
from test_source_connections import SourceCase
from test_source_gateway import Synthetic, daily, bar

PRIVATE = "SENTINEL-not-a-report-field"
RIGHTS = dict.fromkeys(("query","local","compute","evidence","derived","model","session","report"), "allow")


class SourceDeliveryTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.a = Synthetic(self.reg,read=lambda q,_: [{**bar(d), "unquoted":PRIVATE} for d in q.expected_sessions])
        self.b = Synthetic(self.reg,"sina_tencent")
        self.gateway = DataGateway(self.reg)
        self.ledger = self.gateway.ledger
        self.change("baostock","allow-main",scope={"rights":RIGHTS})
        self.change("sina_tencent","allow-check",scope={"rights":RIGHTS})
        self.files = Deliverables(self.path.parent / "files", self.evidence, ledger=self.ledger)
        self.data = {}

    def evidence(self,principal,session,eid):
        return self.data[eid]

    def collect(self, eid, cid="baostock", role="value"):
        row = self.gateway.fetch(daily(connection_ids=(cid,)))
        body = {"status":"ok","data":{"rows":row.records},"source":PRIVATE,"raw":PRIVATE}
        self.data[eid] = body
        with self.store.transaction():
            self.ledger.bind("local","chat","tool",eid,[row.provenance],body,role=role,fields=("close",))
        return row.provenance

    @staticmethod
    def spec(fmt="json"):
        return dict(format=fmt,title="汇总",limitations="测试合成资料",content_kind="model_analysis",
                    evidence_ids=[],tables=[dict(name="概览",columns=[dict(key="kind",label="状态",type="text")],
                                                 rows=[{"kind":"已核对"}])])

    @classmethod
    def raw(cls,eid,fmt="json"):
        return dict(cls.spec(fmt),content_kind="evidence",evidence_ids=[eid],tables=[
            dict(name="收盘",evidence_id=eid,records_path=["data","rows"],
                 columns=[dict(key="close",label="收盘价",type="number")])])

    def test_saving_the_same_display_name_and_priority_keeps_both_downloads(self):
        self.collect("value")
        out = self.files.create("local","chat","approved",self.spec())
        def download():
            return [self.files.download("local",out["id"],part)[1] for part in ("file","metadata")]
        before = download()
        old = self.catalog.get("local","baostock")
        result = self.change("baostock","unchanged",name=" "+old.meta.display_name+" ",priority=old.priority)
        self.assertEqual(result["revision"],old.revision)
        self.assertEqual(before,download())
        self.change("baostock","off",enabled=False)
        with self.assertRaises(Invalid):
            download()

    def test_raw_table_keeps_the_selection_dependency_and_old_links_recheck_both_files(self):
        self.collect("selected-by-a",role="filter")
        self.change("sina_tencent","allow-values",scope={"rights":{**RIGHTS,"raw_export":"allow"}})
        self.collect("value","sina_tencent")
        out = self.files.create("local","chat","approved",self.raw("value"))
        for _ in range(2):
            note = json.loads(self.files.download("local",out["id"],"metadata")[1])
            self.assertEqual(note["content_upstreams"],["baostock","sina"])
            self.assertEqual({(r["role"],r["upstream"]) for r in note["inputs"]},
                             {("filter","baostock"),("value","sina")})
            self.assertNotIn(PRIVATE,str(note))
            self.assertNotIn("reference_json",str(note))
            self.assertNotIn("selected-by-a",note["sources"])
        self.change("baostock","selection-now-local",scope={"rights":{**RIGHTS,"report":"deny"}})
        for part in ("file","metadata"):
            with self.assertRaises(Invalid):
                self.files.download("local",out["id"],part)
        with self.assertRaises(Invalid):
            self.files.create("local","chat","new-raw",self.raw("value"))

    def test_report_needed_for_delivery_note_even_when_the_values_allow_raw_export(self):
        self.change("baostock","raw-no-note",scope={"rights":{**RIGHTS,"raw_export":"allow","report":"deny"}})
        self.collect("price")
        with self.assertRaises(Invalid):
            self.files.create("local","chat","no-notes",self.raw("price"))

    def test_unverified_legacy_analysis_and_copies_in_notes_cannot_be_delivered(self):
        self.collect("price")
        plan = self.ledger.plan("local","chat","model_analysis",[],{})
        for kind,version in (("evidence",2),("model_analysis",2),("model_analysis",3)):
            with self.subTest(kind=kind,version=version),self.assertRaisesRegex(Invalid,"重新生成"):
                self.ledger.delivery("local","chat",{**plan,"kind":kind,"version":version})
        for field in ("title","limitations","label","unit","name"):
            spec = self.spec()
            table = spec["tables"][0]
            target = spec if field in ("title","limitations") else table if field=="name" else table["columns"][0]
            target[field] = "价格 48.9521"
            with self.subTest(field=field), self.assertRaises(Invalid):
                self.files.create("local","chat","invalid-"+field,spec)
        self.assertFalse(list(self.files.root.iterdir()))

    def test_a_new_tool_filter_arriving_while_rendering_invalidates_the_pending_report(self):
        from huohuo.deliverables.service import render_file
        self.collect("price")
        def render(*args):
            self.collect("late-filter","sina_tencent",role="filter")
            return render_file(*args)
        with patch("huohuo.deliverables.service.render_file",side_effect=render), self.assertRaises(Invalid):
            self.files.create("local","chat","stale",self.spec())
        self.assertFalse(list(self.files.root.rglob("manifest.json")))

    def test_download_blocks_loss_of_a_dependency_and_does_not_expand_to_later_tools(self):
        self.collect("price")
        out = self.files.create("local","chat","report",self.spec())
        self.collect("later","sina_tencent",role="filter")
        self.change("sina_tencent","inactive",enabled=False)
        self.files.download("local",out["id"],"file")
        self.data["price"]["data"]["rows"][0]["close"] = 1000
        for part in ("file","metadata"):
            with self.assertRaises(Invalid):
                self.files.download("local",out["id"],part)

    def test_lost_last_row_of_a_filter_is_not_silently_ignored(self):
        self.collect("choose",role="filter")
        self.collect("value","sina_tencent")
        self.db.execute("DELETE FROM data_source_uses WHERE object_id='choose'")
        with self.assertRaises(Invalid):
            self.files.create("local","chat","broken",self.spec())

    def test_all_formats_notes_even_with_empty_ids_and_download_revocation(self):
        self.collect("filter",role="filter")
        self.collect("value","sina_tencent")
        for fmt in ("csv","xlsx","json"):
            out = self.files.create("local","chat",fmt,self.spec(fmt))
            self.assertEqual(set(out["evidence_ids"]), {"filter","value"})
            for part in ("file","metadata"):
                raw = self.files.download("local",out["id"],part)[1]
                if fmt == "xlsx" and part == "file":
                    with zipfile.ZipFile(io.BytesIO(raw)) as z:
                        raw = b"".join(z.read(n) for n in z.namelist())
                self.assertNotIn(PRIVATE.encode(), raw)
                self.assertNotIn(b"unquoted", raw)
        self.change("baostock","revoke",enabled=False)
        for part in ("file","metadata"):
            with self.assertRaises(Invalid):
                self.files.download("local",out["id"],part)
        with self.assertRaises(Invalid):
            self.files.create("local","chat","again",self.spec())

    def test_two_adapters_do_not_supply_two_independent_upstreams(self):
        Synthetic(self.reg,"akshare")
        self.change("akshare","allow-aggregate",scope={"rights":RIGHTS})
        with self.gateway.execution() as execution:
            a = self.collect("direct","sina_tencent")
            b = self.collect("aggregated","akshare")
            self.assertEqual(len(execution.sources),2)
            self.assertNotEqual(a["adapter_id"],b["adapter_id"])
            self.assertEqual({a["upstream"],b["upstream"]},{"sina"})
        out = self.files.create("local","chat","single-upstream",self.spec())
        note = json.loads(self.files.download("local",out["id"],"metadata")[1])
        self.assertEqual(note["content_upstreams"],["sina"])
        self.assertEqual(set(note["sources"]),{"direct","aggregated"})
        self.assertEqual(note["sources"]["aggregated"]["content_upstreams"],["sina"])
        self.change("akshare","stop-aggregate",enabled=False)
        with self.assertRaises(Invalid):
            self.files.download("local",out["id"],"file")

    def test_chat_projection_prohibits_implicit_export_even_without_cited_id(self):
        self.collect("cited")
        proof = self.gateway.fetch(daily(connection_ids=("sina_tencent",))).provenance
        with self.store.transaction():
            self.ledger.bind("local","chat","context","metrics",[proof],{"count":2})
        out = self.files.create("local","chat","first",self.spec())
        self.change("sina_tencent","stop-strategy-data",enabled=False)
        with self.assertRaises(Invalid):
            self.files.create("local","chat","second",self.spec())
        with self.assertRaises(Invalid):
            self.files.download("local",out["id"])

    def test_legacy_local_tool_result_cannot_restore_historical_details(self):
        from huohuo.data_plane.session import replay
        value = replay(self.gateway,"local","chat","unbound",canonical({"data":PRIVATE}),"strategy_pool_lookup")
        self.assertNotIn(PRIVATE,str(value))
        self.assertEqual(value["status"],"unavailable")

    def test_report_requires_field_level_access_for_both_files_and_all_session_sources(self):
        self.collect("one", "sina_tencent")
        table = {**self.raw("one")["tables"][0], "origin":"evidence"}
        spec = dict(format="html",content_kind="report",title="收盘汇总",limitations="样本",
                    blocks=[dict(type="table",table="收盘")],tables=[table],evidence_ids=["one"])
        with self.assertRaises(Invalid):
            self.files.create("local","chat","unlicensed",spec)
        for block in (dict(type="paragraph",origin="user_provided",text="价格 1.23"),
                      dict(type="paragraph",origin="model_analysis",title="1.23",text="价格"),
                      dict(type="diagram",origin="model_analysis",layout="relationship",
                           nodes=[dict(id="a",label="价格 1.23")],edges=[])):
            self.assertRaises(Invalid,self.files.create,"local","chat","false-claim",
                              dict(spec,blocks=[block],tables=[],evidence_ids=[]))
        self.change("baostock","allow-fields",scope={"rights":{**RIGHTS,"raw_export":"allow"}})
        self.collect("two")
        self.collect("three", "sina_tencent")
        spec.update(tables=[dict(table,evidence_id="two")],evidence_ids=["two"])
        amount = {**table["columns"][0], "unit":"万元"}
        column = {**table,"evidence_id":"two","columns":[{**amount,"unit":"1.23万元"}]}
        self.assertRaises(Invalid,self.files.create,"local","chat","unit-leak",
                          dict(spec,tables=[column]))
        column["columns"] = [amount]
        spec.update(tables=[column])
        doc = self.files.create("local","chat","permitted",spec)
        for part in ("file","metadata"):
            self.assertNotIn(PRIVATE.encode(),self.files.download("local",doc["id"],part)[1])
        self.change("sina_tencent","blocked",enabled=False)
        for part in ("file","metadata"):
            self.assertRaises(Invalid,self.files.download,"local",doc["id"],part)

    def test_raw_export_requires_exact_fields_and_independent_grant(self):
        self.collect("raw")
        spec = dict(self.spec(),content_kind="evidence",evidence_ids=["raw"],tables=[
            dict(name="收盘",evidence_id="raw",records_path=["data","rows"],
                 columns=[dict(key="close",label="收盘价",type="number")])])
        with self.assertRaises(Invalid):
            self.files.create("local","chat","raw-1",spec)
        self.change("baostock","allow-raw",scope={"rights":{**RIGHTS,"raw_export":"allow"}})
        self.collect("second")
        spec["evidence_ids"] = ["second"]
        spec["tables"][0]["evidence_id"] = "second"
        out = self.files.create("local","chat","raw-2",spec)
        raw = self.files.download("local",out["id"])[1]
        self.assertEqual(json.loads(raw)["tables"][0]["rows"][0], {"close":2})
        self.assertNotIn(PRIVATE.encode(),raw)
        spec["tables"][0]["columns"][0].update(key="unquoted",type="text")
        with self.assertRaises(Invalid):
            self.files.create("local","chat","raw-3",spec)

    def test_historical_missing_or_tampered_link_cannot_authorize(self):
        self.data["old"] = {"status":"ok"}
        with self.assertRaises(Invalid):
            self.files.create("local","chat","old",dict(self.spec(),evidence_ids=["old"]))
        with self.assertRaises(Invalid):
            self.files.create("local","chat","no-input",self.spec())
        proof = self.collect("new")
        with self.store.transaction(), self.assertRaises(Invalid):
            self.ledger.bind("local","chat","tool","spoof",[{**proof,"upstream":"eastmoney"}],self.data["new"])
        self.data["new"]["data"]["rows"][0]["close"] = 999
        with self.assertRaises(Invalid):
            self.files.create("local","chat","tampered",self.spec())

    def test_only_explicit_grant_can_retain_a_bounded_display_table_not_provider_payload(self):
        from huohuo.data_plane.session import _receipt, replay
        result={"status":"ok","data":{"records":[{"code":str(n),"price":n,"cost":None,
            "internal":PRIVATE} for n in (1,2)]}}
        brief,_ = _receipt("minimal",result)
        self.assertEqual(len(brief["data"]["records"]),1)
        self.change("baostock","raw",scope={"rights":{**RIGHTS,"retain":"allow","raw_export":"allow"}})
        proof=self.gateway.fetch(daily(connection_ids=("baostock",))).provenance
        receipt,fields=_receipt("raw",result,retain=True)
        self.assertEqual(len(receipt["data"]["records"]),2)
        self.assertNotIn(PRIVATE,canonical(receipt))
        with self.store.transaction():
            self.ledger.bind("local","chat","tool","raw",[proof],receipt,fields=fields)
        played=replay(self.gateway,"local","chat","raw",canonical(receipt),"query_market")
        self.assertEqual(len(played["data"]["records"]),1)
        self.assertFalse(played["detail_retained"])
        self.data["raw"]=receipt
        spec=dict(self.spec(),content_kind="evidence",evidence_ids=["raw"],tables=[
            dict(name="数据",evidence_id="raw",records_path=["data","records"],
                 columns=[dict(key="price",label="价格",type="number")])])
        artifact=self.files.create("local","chat","table",spec)
        rows=json.loads(self.files.download("local",artifact["id"])[1])["tables"][0]["rows"]
        self.assertEqual(rows,[{"price":1},{"price":2}])
        self.data["raw"]=brief
        self.change("baostock","narrow",scope={"rights":RIGHTS})
        self.assertEqual(replay(self.gateway,"local","chat","raw",canonical(receipt),"query_market")["data"],{})
        with self.assertRaises(Invalid):
            self.files.download("local",artifact["id"])

    def test_recheck_before_publish_and_rollback(self):
        self.collect("one")
        from huohuo.deliverables.service import render_file
        def revoke(*args):
            self.change("baostock","revoked-during-render",enabled=False)
            return render_file(*args)
        with patch("huohuo.deliverables.service.render_file",side_effect=revoke),self.assertRaises(Invalid):
            self.files.create("local","chat","race",self.spec())
        self.assertFalse(list(self.files.root.rglob("manifest.json")))
        self.assertFalse(self.db.execute("select * from data_source_deliveries").fetchall())

    def test_field_specific_revision_includes_selection_inputs(self):
        self.collect("close",role="value")
        response = self.gateway.fetch(daily(connection_ids=("baostock",)))
        with self.store.transaction():
            self.ledger.bind("local","chat","condition","volume",[response.provenance],
                             {"passed": True},role="filter",fields=("volume",))
        self.assertEqual(self.ledger.affected("local","baostock",["volume"]), [("condition","volume")])
        self.assertEqual(self.ledger.affected("other","baostock",["volume"]), [])
        self.assertNotIn(PRIVATE,str([tuple(r) for r in self.db.execute("select * from data_source_uses")]))
