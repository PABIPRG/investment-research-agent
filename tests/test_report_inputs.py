"""Exercise the same market and research bridges that feed real report generation."""
import io
import json
import zipfile
import unittest
from unittest.mock import patch
from datetime import datetime,timezone

import test_api as fixtures
from huohuo.contracts import Invalid
from huohuo.data_plane import DataResponse
from huohuo.market.contracts import envelope
from source_fixtures import grant, quotes
from test_source_delivery import RIGHTS, PRIVATE


class ActualReportTests(unittest.TestCase):
    tearDown = fixtures.ApiTests.tearDown
    call = fixtures.ApiTests.call

    def setUp(self):
        fixtures.ApiTests.setUp(self)
        self.reg = self.service.data_plane_registry
        self.gateway = self.service.data_plane_gateway
        self.ledger = self.gateway.ledger
        self.db = self.ledger.store._connect()
        self.files = self.service.deliverables
        self.calls = []
        self.sample = [{"code":"600519","price":40,"amount_yi":18.0,"internal":PRIVATE}]
        class Scan:
            meta = self.reg.get_meta("akshare")
            def fetch(inner,req,config):
                self.calls.append(req.capability)
                data = self.sample
                content = envelope("eastmoney",{"items":data,"covered_count":len(data)},
                                   as_of=datetime.now(timezone.utc).isoformat())
                return DataResponse("akshare",inner.meta.tier,req.capability,data,raw_meta={"envelope":content})
        self.reg.register(Scan())
        grant(self.reg,"akshare","owner",rights=(*RIGHTS,"batch"))

    def query(self, key, session="research", **args):
        status,body = self.call("/market/query",dict(session_id=session,call_id=key,
            arguments={"operation":"scan","kind":"amount","min_amount_yi":10,**args}))
        self.assertEqual(status,200,body)
        return body

    def export_scope(self, mode):
        c = self.reg.connections
        revision = c.get("owner","akshare").revision
        c.command("owner",dict(action="update",connection_id="akshare",expected_revision=revision,
            request_id=f"export-{revision}",scope={"rights":{**RIGHTS,"batch":"allow","retain":"allow",
                                                            "raw_export":mode}}))

    def source(self, **details):
        connections = self.reg.connections
        revision = connections.get("owner","sina_tencent").revision
        connections.command("owner",dict(action="update",connection_id="sina_tencent",
                            expected_revision=revision,request_id="quote-"+str(revision),**details))

    def quote(self, session, *, report="allow"):
        from huohuo.market.quotes import exchange_metadata
        quotes(self.service,reader=lambda codes,indices:[{**exchange_metadata(code,"SSE"),
            "as_of":datetime.now(timezone.utc).isoformat(),"units":{"price":"CNY/share","previous_close":"CNY/share"},
            "source":"sina","code":code,"price":1388.71,"name":"合成行情原句",
            "previous_close":1300,"currency":"CNY"} for code in codes])
        self.source(scope={"rights":{**RIGHTS,"retain":"allow","raw_export":"deny","report":report}})
        self.export_scope("allow")
        e = self.service.mandates.entities
        e.directory = lambda:dict(status="ok",rows=[{"code":"600519","name":"贵州茅台"}],source={"provider":"synthetic"})
        r = e.resolve("owner",session,"600519行情")
        c = e.confirm("owner",session,r["snapshot_id"],r["version"],
                      {r["mentions"][0]["mention_id"]:"SEC:CN:A:600519"},"synthetic")
        cid = c["confirmations"][0]["confirmation_id"]
        code, data = self.call("/market/query",dict(session_id=session,call_id="a",arguments=dict(
                                    operation="quotes",confirmation_id=cid)))
        self.assertEqual(code,200,data)
        self.assertIn("1388.71",str(data))
        return cid, data["evidence_id"]

    def review(self, session, report):
        from huohuo.research_review import ROLES
        cid, eid = self.quote(session,report=report)
        arguments = {"confirmation_id":cid,
            "signal":{"action":"观望","risk_score":.8,"confidence":.7,"target_price":None,"reasoning":"合成判断"},
            "perspectives":[{"role":r,"summary":"复盘样本论点","evidence_ids":[eid]} for r in ROLES]}
        status, result = self.call("/research-reviews/run",dict(session_id=session,call_id="review",arguments=arguments))
        self.assertEqual(status,200,result)
        return result

    def history(self, session):
        status, result = self.call("/research-reviews/history",{},headers={"X-Huohuo-Chat-Session":session})
        self.assertEqual(status,200,result)
        return result["items"]

    def test_raw_export_uses_only_program_headings_across_all_files_and_receipts(self):
        from test_source_delivery import SourceDeliveryTests as Plans
        self.quote("research")
        b = self.query("b")
        for fmt in ("csv","xlsx","json"):
            with self.subTest(fmt=fmt):
                spec = Plans.raw(b["evidence_id"],fmt)
                spec.update(title="原始对照价 1388.71",limitations="对照观察值 1388.71")
                spec["tables"][0].update(name="合成行情原句",records_path=["data","items"],
                    columns=[dict(key="price",label="报价（对照价 1388.71）",type="number",unit="合成行情原句")])
                code, result = self.call("/deliverables/create",dict(session_id="research",call_id="mixed-"+fmt,spec=spec))
                self.assertEqual(code,200,result)
                self.assertNotIn("1388.71",str(result))
                for part in ("file","metadata"):
                    raw = self.files.download("owner",result["id"],part)[1]
                    if fmt=="xlsx" and part=="file":
                        with zipfile.ZipFile(io.BytesIO(raw)) as sheet:
                            raw = b"".join(sheet.read(n) for n in sheet.namelist())
                    self.assertNotIn(b"1388.71",raw)
                    self.assertNotIn("合成行情原句".encode(),raw)
                    if part=="metadata":
                        self.assertEqual(json.loads(raw)["columns"][0]["columns"][0]["label"],"价格")
                    else:
                        self.assertIn(b"40",raw)
        self.source(enabled=False)
        # Only genuine B values survive. This is not a cross-source calculation.
        self.assertNotIn(b"1388.71",self.files.download("owner",result["id"])[1])
        self.assertNotIn(b"1388.71",self.files.download("owner",result["id"],"metadata")[1])

    def test_report_denied_for_review_seen_in_another_session_even_if_omitted(self):
        from test_source_delivery import SourceDeliveryTests as Plans
        self.review("earlier","deny")
        b = self.query("b",session="later")
        [item] = self.history("later")
        for fmt in ("csv","xlsx","json"):
            with self.subTest(fmt=fmt):
                spec = Plans.spec(fmt)
                spec["evidence_ids"] = [b["evidence_id"]]
                spec["tables"][0]["rows"][0]["kind"] = item["perspectives"][0]["summary"]
                self.assertEqual(self.call("/deliverables/create",
                    dict(session_id="later",call_id="mixed-"+fmt,spec=spec))[0],400)
        self.assertFalse(list(self.files.root.rglob("manifest.json")))
        self.query("unrelated",session="independent")
        self.assertTrue(self.files.create("owner","independent","legitimate",Plans.spec())["id"])

    def test_review_origin_rechecked_on_download_without_copying_its_text_into_notes(self):
        from test_source_delivery import SourceDeliveryTests as Plans
        self.review("earlier","allow")
        self.query("b",session="later")
        self.assertEqual(self.history("later"),self.history("later"))
        self.assertEqual(len(self.ledger.contexts("owner","later")),1)
        out = self.files.create("owner","later","ok",Plans.spec())
        notes = json.loads(self.files.download("owner",out["id"],"metadata")[1])
        self.assertEqual(set(notes["content_upstreams"]),{"sina","eastmoney"})
        self.assertNotIn("复盘样本论点",str(notes))
        self.source(enabled=False)
        self.assertFalse(self.history("later"))
        for part in ("metadata","file"):
            with self.assertRaises(Invalid):
                self.files.download("owner",out["id"],part)
        with self.assertRaises(Invalid):
            self.files.by_call("owner","later","ok")

    def test_missing_original_behind_cross_session_history_revokes_both_downloads(self):
        from test_source_delivery import SourceDeliveryTests as Plans
        self.review("earlier","allow")
        self.query("b",session="later")
        [item] = self.history("later")
        out = self.files.create("owner","later","before",Plans.spec())
        eid = item["evidence_refs"][0]["evidence_id"]
        self.db.execute("DELETE FROM research_tool_calls WHERE principal='owner' AND session='earlier' AND id=?",(eid,))
        self.assertFalse(self.history("later"))
        for part in ("metadata","file"):
            with self.assertRaises(Invalid):
                self.files.download("owner",out["id"],part)
        with self.assertRaises(Invalid):
            self.files.create("owner","later","after",Plans.spec())

    def test_analysis_cannot_relabel_copy_reorder_or_shrink_restricted_quotes(self):
        self.sample = [dict(code=k,price=p,amount_yi=a) for k,p,a in (
            ("600519",48.9521,19.7317),("601088",38.8256,17.7331),("002594",10.2371,16.8827))]
        self.export_scope("deny")
        item = self.query("denied")
        eid = item["evidence_id"]
        raw = [{"code":r["code"],"price":r["price"]} for r in item["data"]["items"]]
        self.assertEqual(len(raw),3)
        # The second and third prices were shown to the model but never retained.
        saved = self.db.execute("SELECT result FROM research_tool_calls WHERE id=?",(eid,)).fetchone()[0]
        self.assertNotIn("38.8256",saved)
        self.assertNotIn("10.2371",saved)
        def submit(call,fmt,rows,*,key=eid,session="research",omit=False):
            fields = rows[0] if rows else raw[0]
            columns = [dict(key=k,label=k,type="text" if isinstance(v,str) else "number") for k,v in fields.items()]
            table = dict(name="行情",columns=columns)
            if rows:
                table.update(rows=rows)
            else:
                table.update(evidence_id=key,records_path=["data","items"])
            spec = dict(format=fmt,title="受控测试",limitations="合成输入",evidence_ids=[] if omit else [key],
                        content_kind="model_analysis" if rows else "evidence",tables=[table])
            return self.call("/deliverables/create",dict(session_id=session,call_id=call,spec=spec))

        for fmt in ("csv","xlsx","json"):
            for name,rows in (
                ("direct",None),("copy",raw),
                ("rename",[{"x":r["price"],"y":r["code"]} for r in reversed(raw)]),
                ("slice",[{"v":r["price"]} for r in raw[1:]]),
                ("one",[{"结论":"价格为 10.2371 元"}]),("code",[{"标记":"002594"}]),
                ("string",[{"v":"３８．８２５６"}]),("omitted",raw)):
                with self.subTest(fmt=fmt,case=name):
                    code,_ = submit(name+fmt,fmt,rows,omit=name=="omitted")
                    self.assertEqual(code,400)
        self.assertFalse(list(self.files.root.rglob("manifest.json")))
        self.export_scope("allow")
        allowed = self.query("permitted",session="fresh")
        for fmt in ("csv","xlsx","json"):
            status,result = submit("direct"+fmt,fmt,None,key=allowed["evidence_id"],session="fresh")
            self.assertEqual(status,200,result)
            self.assertTrue(self.files.download("owner",result["id"],"file")[1])

    def test_restricted_source_can_still_supply_narrative_and_program_computed_coverage(self):
        self.export_scope("deny")
        entry = self.query("summary")
        eid = entry["evidence_id"]
        table = dict(name="摘要",columns=[dict(key="comment",label="结论",type="text"),
                                       dict(key="count",label="覆盖数量",type="number")],
                     rows=[{"comment":"行情分化，仍需核对公告","count":{"calculation":"covered_count","evidence_id":eid}}])
        spec = dict(format="json",title="2026年筛选小结",limitations="合成输入",evidence_ids=[],
                    content_kind="model_analysis",tables=[table])
        out = self.files.create("owner","research","summary-file",spec)
        raw = json.loads(self.files.download("owner",out["id"])[1])
        self.assertEqual(raw["tables"][0]["rows"][0]["count"],1)
        self.assertNotIn("600519",str(raw))
        self.assertNotIn("price",str(raw))
        self.assertNotIn(PRIVATE,str(raw))
        for bad in ({"calculation":"covered_count","evidence_id":"nonexistent"},
                    {"calculation":"covered_count","evidence_id":eid,"value":40},
                    {"calculation":"price","evidence_id":eid}):
            table["rows"][0]["count"] = bad
            with self.assertRaises(Invalid):
                self.files.create("owner","research","not-a-calculation",spec)
        self.export_scope("allow")
        for part in ("metadata","file"):
            with self.assertRaises(Invalid):
                self.files.download("owner",out["id"],part)

    def test_restricted_prices_cannot_be_spelled_out_in_analysis_or_its_note(self):
        from test_source_delivery import SourceDeliveryTests
        self.quote("prices")
        for fmt in ("csv","xlsx","json"):
            for i,price in enumerate(("一千三百八十八元七角一分","一三八八点七一","壹仟叁佰捌拾捌圓柒角壹分",
                    "①③⑧⑧．⑦①","一 三 八 八 点 七 一","一\u200b三八八","Ⅷ","one thousand three hundred",
                    "１３８８．７１","幺叁捌捌","一","两角","陆元","参佰元","1388 年","一百万元")):
                spec = SourceDeliveryTests.spec(fmt)
                spec["tables"][0]["rows"][0]["kind"] = "该日现价为"+price
                with self.subTest(fmt=fmt,price=price),self.assertRaises(Invalid):
                    self.files.create("owner","prices",f"blocked-{fmt}-{i}",spec)
            for field in ("title","limitations","name","label","unit","key"):
                spec = SourceDeliveryTests.spec(fmt)
                table = spec["tables"][0]
                target = spec if field in ("title","limitations") else table if field=="name" else table["columns"][0]
                target[field] = "一三八八点七一"
                if field=="key":
                    table["rows"] = [{target[field]:"结论"}]
                with self.subTest(fmt=fmt,field=field),self.assertRaises(Invalid):
                    self.files.create("owner","prices","bad-"+field+fmt,spec)
            spec = SourceDeliveryTests.spec(fmt)
            spec.update(title="二〇二六年三季报",limitations="2026 年第三季度，需进一步核对原文")
            spec["tables"][0]["rows"] = [{"kind":s} for s in (
                "两地公告口径一致，零售业务仍待核实", "两家公司均有改善，仍需参考第三方公告",
                "北京及大陆其他地区的参与情况有待核实", "2026年Q3，需进一步核对原文")]
            out = self.files.create("owner","prices","good-"+fmt,spec)
            for part in ("file","metadata"):
                self.assertTrue(self.files.download("owner",out["id"],part)[1])
        self.assertEqual(len(list(self.files.root.rglob("manifest.json"))),3)

    def test_analysis_rejects_verbatim_field_even_if_spaced_or_punctuated(self):
        from huohuo.deliverables.analysis import Analysis
        analysis = Analysis({"a":{"data":{"items":[{"title":"供应商样本（仅限查阅）"}]}}})
        for text in ("供应商样本（仅限查阅）","摘录：供应商样本，仅限查阅","供应商样本  仅限查阅"):
            with self.subTest(text=text),self.assertRaises(Invalid):
                analysis.narrative(text)
        self.assertEqual(analysis.narrative("仍需核对供应商范围"),"仍需核对供应商范围")

    def test_previous_report_links_recheck_text_without_invalidating_safe_files(self):
        from test_source_delivery import SourceDeliveryTests
        from huohuo.deliverables.analysis import Analysis
        self.quote("legacy")
        current_plan = self.ledger.plan
        def old_plan(*args):
            result = current_plan(*args)
            result.pop("analysis_text_version",None)
            return result
        for fmt in ("csv","xlsx","json"):
            with patch.object(self.ledger,"plan",side_effect=old_plan),patch.object(Analysis,"narrative",side_effect=lambda v:v):
                spec = SourceDeliveryTests.spec(fmt)
                safe = self.files.create("owner","legacy","safe-"+fmt,spec)
                spec["tables"][0]["rows"] = [{"kind":"该日现价为一千三百八十八元七角一分"}]
                unsafe = self.files.create("owner","legacy","unsafe-"+fmt,spec)
            for part in ("file","metadata"):
                self.assertTrue(self.files.download("owner",safe["id"],part)[1])
                with self.subTest(fmt=fmt,part=part),self.assertRaises(Invalid):
                    self.files.download("owner",unsafe["id"],part)

    def test_filter_is_inferred_from_actual_request_even_if_ids_are_omitted(self):
        from test_source_delivery import SourceDeliveryTests
        item = self.query("screen")
        self.assertEqual(item["status"],"ok",item)
        self.assertEqual(item["data_sources"][0]["role"],"filter")
        key = item["evidence_id"]
        [entry] = self.ledger.rows("owner","tool",key,"research")
        self.assertEqual(entry["role"],"filter")
        self.assertEqual(entry["formula"],"market_scan.amount")
        self.assertIn(("tool",key),self.ledger.affected("owner","akshare",["amount_yi"]))
        self.assertIn(("tool",key),self.ledger.affected("owner","akshare",["amount"]))
        self.assertNotIn(("tool",key),self.ledger.affected("owner","akshare",["volume"]))
        table = self.files.create("owner","research","screen-result",SourceDeliveryTests.spec())
        self.assertEqual(table["evidence_ids"],[key])
        meta = json.loads(self.files.download("owner",table["id"],"metadata")[1])
        self.assertEqual(meta["inputs"][0]["role"],"filter")
        self.assertNotIn(PRIVATE,str(meta))
        self.assertEqual(self.calls,["market_scan"])
        self.assertNotIn(PRIVATE,str(self.query("screen")))

    def test_restricted_queries_cannot_leak_through_adjacent_ranges_or_model_replay(self):
        c = self.reg.connections
        account = c.get("owner","akshare")
        c.command("owner",dict(action="update",connection_id="akshare",expected_revision=account.revision,
            request_id="recipient-limited",
            scope={"rights":{**RIGHTS,"batch":"allow"},"recipients":["fixed-model"]}))
        for i,threshold in enumerate((10,11,11)):
            result = self.query("range-"+str(min(i,1)),min_amount_yi=threshold)
            self.assertEqual(result["status"],"unavailable")
            self.assertNotIn("600519",str(result))
            self.assertNotIn(PRIVATE,str(result))
        self.assertFalse(self.calls)
        self.assertFalse(self.db.execute("SELECT 1 FROM data_source_uses WHERE kind='tool'").fetchone())
        stored = [r[0] for r in self.db.execute("SELECT result FROM research_tool_calls")]
        self.assertNotIn(PRIVATE,str(stored))
