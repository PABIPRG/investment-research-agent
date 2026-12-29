from storage_fixtures import raw_connection
import hashlib
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path

from huohuo.server import Service


class DeliverablesApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.server = Service({'host': '127.0.0.1', 'port': 0, 'principal': 'alice',
                               'user_token': 'owner', 'worker_token': 'worker',
                               'database': str(Path(self.tmp.name) / 'db.sqlite')})
        # A real governed call provides dependencies even though the model passes [].
        from huohuo.data_plane import SinaTencentProvider
        from huohuo.market.quotes import exchange_metadata
        from huohuo.market.contracts import utc_now
        registry = self.server.data_plane_registry
        def quotes(codes,indices):
            return [{**exchange_metadata(c,"SSE"),"source":"sina","code":c,"as_of":utc_now(),
                     "price":13.5,"volume":723049,"units":{"price":"CNY/share"}} for c in codes]
        registry.register(SinaTencentProvider(quote_reader=quotes))
        registry.connections.command("alice",dict(action="update",request_id="allow",expected_revision=1,
            connection_id="sina_tencent",scope={"rights":dict.fromkeys(("model","evidence","session","report"),"allow")}))
        from huohuo.data_plane.session import finish, SESSION_ACTIONS
        import huohuo.execution as execution
        g = self.server.data_plane_gateway
        key = execution.digest(["alice","chat","fixture","query_market"])
        with raw_connection(self.server.repo, write=True) as db:
            db.execute("INSERT INTO research_tool_calls VALUES(?,?,?,?,?,?,?,?,?)",
                       (key,"alice","chat","fixture","query_market","test",'{"operation":"quotes"}',None,1))
        with g.execution(actions=SESSION_ACTIONS) as run:
            result = self.server.market.query({"operation":"quotes","codes":["600519"]})
            self.assertEqual(result["status"],"ok")
            self.quote_day = result["data"]["items"][0]["as_of"]
            finish(self.server.repo,g,run,"alice","chat",key,"query_market",result)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown(); self.server.server_close(); self.thread.join()
        self.server.mandates.store.close()
        self.tmp.cleanup()

    def call(self, path, body, token='owner', origin=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port)
        headers = {'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token}
        if origin: headers['Origin'] = origin
        connection.request('POST', path, json.dumps(body).encode(), headers)
        response = connection.getresponse()
        result = (response.status, dict(response.getheaders()), response.read())
        connection.close()
        return result

    def create(self, **extra):
        return self.call('/deliverables/create', {'session_id': 'chat', 'call_id': 'first',
            'spec': {'format': 'json', 'title': '测试', 'content_kind': 'model_analysis',
                     'evidence_ids': [], 'limitations': '用户提供/模型整理，未核验', 'tables': []}, **extra})

    def test_unretained_quote_fields_still_participate_in_the_analysis(self):
        from datetime import datetime, timedelta, timezone
        day = datetime.fromisoformat(self.quote_day).astimezone(timezone(timedelta(hours=8))).date()
        status, _, raw = self.create()
        self.assertEqual(status,200,raw)
        report = json.loads(raw)["id"]
        query = dict(action="revision",connection_id="sina_tencent",symbol="600519",
                     trade_date=day.isoformat(),market="CN",field="volume")
        status, _, read = self.call("/data-plane/agreements",query)
        self.assertEqual(status,200,read)
        self.assertEqual({(r["id"],r["status"]) for r in json.loads(read)["items"] if r["kind"]=="delivery"},
                         {(report,"used")})
        self.assertNotIn(b"723049",read)
        # Lineage does not give raw-export access to a field excluded from the receipt.
        with raw_connection(self.server.repo) as db:
            self.assertNotIn("723049",db.execute("SELECT result FROM research_tool_calls").fetchone()[0])
            self.assertNotIn("volume",db.execute("SELECT fields_json FROM data_source_uses WHERE kind='tool'").fetchone()[0])

    def test_history_only_links_days_and_fields_actually_returned_before_receipt_reduction(self):
        from huohuo.data_plane.session import finish, SESSION_ACTIONS
        from source_fixtures import grant
        from test_source_gateway import Synthetic, daily, bar
        gateway = self.server.data_plane_gateway
        grant(gateway.registry,"baostock","alice",rights=("model","session","evidence","report","derived"))
        Synthetic(gateway.registry,read=lambda q,_:[
            dict(bar(d),volume=None if d=="2025-01-02" else 43210) for d in q.expected_sessions])
        with self.server.repo.session(True) as db:
            db.tools.create(identifier="history",principal="alice",session="chat",call_id="recent",
                tool_id="quote_history",fingerprint="test",request='{"limit":2}',result=None,created_at=1)
        with gateway.execution(actions=SESSION_ACTIONS) as run:
            response=run.fetch(daily(principal="alice",connection_ids=("baostock",)))
            result={"status":"ok","tool_id":"quote_history","data":{"records":response.records[-2:]}}
            finish(self.server.repo,gateway,run,"alice","chat","history","quote_history",result)
        status,_,raw=self.create()
        self.assertEqual(status,200,raw)
        target=json.loads(raw)["id"]
        def reports(day,field):
            status,_,body=self.call("/data-plane/agreements",dict(action="revision",
                connection_id="baostock",symbol="600519",market="CN",trade_date=day,field=field))
            self.assertEqual(status,200,body)
            self.assertNotIn(b'"volume":43210',body.replace(b" ",b""))
            return {r["id"] for r in json.loads(body)["items"] if r["kind"]=="delivery"}
        self.assertEqual(reports("2025-01-03","volume"),{target})
        self.assertEqual(reports("2025-01-02","volume"),set())
        self.assertEqual(reports("2025-01-02","close"),{target})
        self.assertEqual(reports("2025-01-01","close"),set())

    def test_authenticated_binary_and_metadata_and_receipt(self):
        status, _, raw = self.create()
        self.assertEqual(status, 200, raw)
        saved = json.loads(raw)
        self.assertNotIn(self.tmp.name,saved['file_path'])
        self.assertNotIn(self.tmp.name,saved['metadata_path'])
        for part in ('file', 'metadata'):
            status, headers, content = self.call('/deliverables/download', {'id': saved['id'], 'part': part})
            self.assertEqual(status, 200)
            self.assertEqual(headers['Cache-Control'], 'no-store')
            self.assertIn("filename*=UTF-8''", headers['Content-Disposition'])
            self.assertEqual(hashlib.sha256(content).hexdigest(), headers['X-Content-SHA256'])
            self.assertNotIn('owner', content.decode())
        status, _, raw = self.call('/deliverables/inspect', {'session_id': 'chat', 'source_call_id': 'first'})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(raw), saved)
        self.assertEqual(self.create()[2], json.dumps(saved, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode())

    def test_auth_origin_session_and_parameter_boundaries(self):
        saved = json.loads(self.create()[2])
        for token in ('worker', 'wrong'):
            self.assertEqual(self.call('/deliverables/download', {'id': saved['id'], 'part': 'file'}, token=token)[0], 403)
        self.assertEqual(self.create(principal='bob')[0], 400)
        self.assertEqual(self.call('/deliverables/inspect', {'session_id': 'other', 'id': saved['id']})[0], 400)
        self.assertEqual(self.call('/deliverables/download', {'session_id': 'other', 'id': saved['id'], 'part': 'file'})[0], 400)
        self.assertEqual(self.call('/deliverables/download', {'id': '../db.sqlite', 'part': 'file'})[0], 400)
        self.assertEqual(self.call('/deliverables/download', {'id': saved['id'], 'part': 'file'}, origin='https://evil.invalid')[0], 403)

    def test_composed_report_rejects_bad_fields_without_creating_a_partial_receipt(self):
        paragraph = dict(type='paragraph', origin='model_analysis', text='纯文字摘要')
        spec = dict(format='html', title='研究纪要', content_kind='report', blocks=[paragraph],
                    evidence_ids=[], limitations='无外部来源')
        for change in (dict(text=chr(0xd800)), dict(style='display:none'), dict(origin='evidence'),
                       dict(html='<p>替换报告</p>')):
            status, _, _ = self.create(spec={**spec, 'blocks': [{**paragraph, **change}]})
            self.assertEqual(status, 400)
        status, _, raw = self.create(spec=spec)
        self.assertEqual(status, 200, raw)
        saved = json.loads(raw)
        self.assertEqual(saved['content_kind'], 'report')
        request = {'session_id': 'chat', 'id': saved['id'], 'part': 'file'}
        status, headers, body = self.call('/deliverables/download', request)
        self.assertEqual(status, 200)
        self.assertIn('纯文字摘要', body.decode())
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertEqual(headers['Content-Type'], 'text/html; charset=utf-8')
        self.assertEqual(self.call('/deliverables/download', request, token='worker')[0], 403)
        self.assertEqual(self.create(spec=spec)[2], raw)

    def test_svg_is_a_verified_attachment_and_cannot_be_read_across_sessions(self):
        block = dict(type='diagram', layout='flowchart', origin='model_analysis',
                     nodes=[dict(id='a', label='开始'), dict(id='b', label='结束')],
                     edges=[{'from': 'a', 'to': 'b'}])
        spec = dict(format='svg', title='决策路径', content_kind='report', evidence_ids=[],
                    limitations='合成示例', blocks=[block])
        self.assertEqual(self.create(spec=dict(spec, svg='<svg/>'))[0], 400)
        status, _, raw = self.create(spec=spec)
        self.assertEqual(status, 200, raw)
        saved = json.loads(raw)
        request = {'id': saved['id'], 'part': 'file', 'session_id': 'chat'}
        self.assertEqual(self.call('/deliverables/download', request, token='worker')[0], 403)
        self.assertEqual(self.call('/deliverables/download', dict(request, session_id='elsewhere'))[0], 400)
        status, headers, content = self.call('/deliverables/download', request)
        self.assertEqual(status, 200)
        self.assertEqual(headers['Content-Type'].split(';')[0], 'image/svg+xml')
        self.assertIn('attachment;', headers['Content-Disposition'])
        self.assertTrue(headers['Content-Disposition'].endswith('.svg'))
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(hashlib.sha256(content).hexdigest(), saved['sha256'])
        (self.server.deliverables.root / saved['id'] / saved['filename']).write_bytes(b'<svg/>')
        self.assertEqual(self.call('/deliverables/download', request)[0], 400)

    def test_index_report_is_an_authenticated_attachment_with_restrictive_headers(self):
        from huohuo.data_plane import DataRequest
        from huohuo.data_plane.session import finish, SESSION_ACTIONS
        from huohuo.execution import digest
        from source_fixtures import grant
        from unittest.mock import patch
        tool = "index_performance_lookup"
        key = digest(["alice","chat","index",tool])
        with raw_connection(self.server.repo, write=True) as db:
            db.execute("INSERT INTO research_tool_calls VALUES(?,?,?,?,?,?,?,?,?)",
                       (key,"alice","chat","index",tool,"test","{}",None,1))
        gateway = self.server.data_plane_gateway
        grant(gateway.registry, "akshare", rights=("model","session","evidence","retain","report","raw_export"))
        rows = [{"日期":"2026-10-23","收盘":123,"内部列":"PRIVATE-INDEX"},
                {"日期":"2026-10-26","收盘":124,"内部列":"PRIVATE-INDEX"}]
        with (gateway.execution(actions=SESSION_ACTIONS) as run,
              patch("huohuo.data_plane.providers.akshare.AkShareProvider._call",return_value=rows)):
            data = gateway.fetch(DataRequest("research_table", principal="alice", upstream="sina",
                params={"function":"stock_zh_index_daily","kwargs":{"symbol":"sh000300"}}))
            finish(self.server.repo, gateway, run, "alice", "chat", key, tool,
                   {"status":"ok","tool_id":tool,"data":{"index_code":"000300","index_name":"合成指数",
                    "records":data.records}})
        status, _, raw = self.create(spec={'format': 'html', 'title': '离线走势', 'content_kind': 'evidence',
                                          'evidence_ids': [key], 'limitations': '合成数据'})
        self.assertEqual(status, 200, raw)
        body = {'id': json.loads(raw)['id'], 'part': 'file', 'session_id': 'chat'}
        self.assertEqual(self.call('/deliverables/download', body, token='worker')[0], 403)
        self.assertEqual(self.call('/deliverables/download', {**body, 'session_id': 'elsewhere'})[0], 400)
        status, headers, content = self.call('/deliverables/download', body)
        self.assertEqual(status, 200)
        self.assertIn('attachment;', headers['Content-Disposition'])
        self.assertTrue(headers['Content-Disposition'].endswith('.html'))
        self.assertIn(b'123',content)
        self.assertNotIn(b'PRIVATE-INDEX',content)
        notes = self.call('/deliverables/download',{**body,'part':'metadata'})[2]
        self.assertNotIn(b'PRIVATE-INDEX',notes)
        self.assertNotIn("data",json.loads(notes)["sources"][key])
        self.assertEqual(headers['Content-Type'], 'text/html; charset=utf-8')
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(hashlib.sha256(content).hexdigest(), headers['X-Content-SHA256'])
