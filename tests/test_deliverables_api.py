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
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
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

    def test_authenticated_binary_and_metadata_and_receipt(self):
        status, _, raw = self.create()
        self.assertEqual(status, 200, raw)
        saved = json.loads(raw)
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
        Path(saved['file_path']).write_bytes(b'<svg/>')
        self.assertEqual(self.call('/deliverables/download', request)[0], 400)

    def test_index_report_is_an_authenticated_attachment_with_restrictive_headers(self):
        self.server.deliverables.evidence = lambda *_: {
            'status': 'ok', 'tool_id': 'index_performance_lookup', 'source': '合成行情',
            'data': {'index_name': '合成指数', 'index_code': '000300',
                     'records': [{'date': '2026-10-23', 'close': 123}, {'date': '2026-10-26', 'close': 124}]},
        }
        status, _, raw = self.create(spec={'format': 'html', 'title': '离线走势', 'content_kind': 'evidence',
                                          'evidence_ids': ['sample'], 'limitations': '合成数据'})
        self.assertEqual(status, 200, raw)
        body = {'id': json.loads(raw)['id'], 'part': 'file', 'session_id': 'chat'}
        self.assertEqual(self.call('/deliverables/download', body, token='worker')[0], 403)
        self.assertEqual(self.call('/deliverables/download', {**body, 'session_id': 'elsewhere'})[0], 400)
        status, headers, content = self.call('/deliverables/download', body)
        self.assertEqual(status, 200)
        self.assertIn('attachment;', headers['Content-Disposition'])
        self.assertTrue(headers['Content-Disposition'].endswith('.html'))
        self.assertEqual(headers['Content-Type'], 'text/html; charset=utf-8')
        self.assertIn('sandbox', headers['Content-Security-Policy'])
        self.assertEqual(headers['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(hashlib.sha256(content).hexdigest(), headers['X-Content-SHA256'])
