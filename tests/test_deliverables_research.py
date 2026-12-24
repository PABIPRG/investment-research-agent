from storage_fixtures import raw_connection
import io
import json
import tempfile
import unittest
from pathlib import Path

from huohuo.contracts import Invalid
from huohuo.deliverables.service import Deliverables
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_entities.tool_bridge import ResearchToolBridge


SCOPE = {'entity_id': 'SEC:CN:A:000001', 'exchange': 'SZSE', 'operation': 'quote_snapshot'}


class ResearchDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repository(Path(self.tmp.name) / 'business.sqlite')
        self.core = Mandates(self.repo, 'test')
        self.bridge = ResearchToolBridge(self.repo, self.core.entities)

    def tearDown(self):
        self.core.store.close()
        self.tmp.cleanup()

    def start(self):
        item = self.repo.create('alice', 'research', SCOPE, '一次报价研究')
        attempt = self.repo.claim('worker')
        return item, attempt

    def receipt(self, attempt, price='12.34'):
        return self.repo.save_evidence(attempt['attempt_id'], attempt['lease_token'], {
            'status': 'ok', 'scope': SCOPE, 'source': 'fixture',
            'observed_at': '2026-11-23T06:38:54Z', 'values': {'price': price},
        })['evidence_id']

    def finish(self, item, attempt, eid):
        self.repo.finish(attempt['attempt_id'], attempt['lease_token'], {
            'status': 'succeeded', 'execution_id': item['execution_id'], 'scope': SCOPE,
            'evidence_ids': [eid], 'summary': '已保存测试行情证据',
        })

    def test_completed_research_can_be_delivered_with_authoritative_receipt(self):
        from openpyxl import load_workbook
        item, attempt = self.start()
        eid = self.receipt(attempt)
        self.finish(item, attempt, eid)
        service = Deliverables(Path(self.tmp.name) / 'workspace', self.bridge.delivery_evidence)
        result = service.create('alice', 'another-chat', 'file', {
            'format': 'xlsx', 'title': '研究整理', 'content_kind': 'model_analysis',
            'evidence_ids': [eid], 'limitations': '合成回归数据，模型整理',
            'tables': [{'name': '报价', 'columns': [{'key': 'price', 'label': '价格', 'type': 'number'}],
                        'rows': [{'price': 12.34}]}],
        })
        _, raw = service.download('alice', result['id'])
        self.assertEqual(load_workbook(io.BytesIO(raw))['报价']['A2'].value, 12.34)
        _, raw = service.download('alice', result['id'], 'metadata')
        source = json.loads(raw)['sources'][eid]
        self.assertEqual(source['execution_id'], item['execution_id'])
        self.assertEqual(source['attempt_id'], attempt['attempt_id'])
        self.assertEqual(source['attempt_status'], 'succeeded')
        self.assertNotIn('values',source)
        with self.assertRaises(Invalid):
            self.bridge.delivery_evidence('bob', 'another-chat', eid)
        # 普通工具证据接口继续要求当前对话，不放宽原有读取边界。
        with self.assertRaises(Invalid):
            self.bridge.evidence('alice', 'another-chat', eid)

    def test_report_projects_only_adopted_research_values_for_the_owner(self):
        item, attempt = self.start()
        eid = self.receipt(attempt)
        unused = self.receipt(attempt, '999.99')
        self.finish(item, attempt, eid)
        service = Deliverables(Path(self.tmp.name) / 'workspace', self.bridge.delivery_evidence)

        def report(user, source_id):
            return service.create(user, 'another-chat', 'report', {
                'format': 'html', 'title': '报价小结', 'content_kind': 'report',
                'evidence_ids': [source_id], 'limitations': '合成资料',
                'tables': [{'name': '报价', 'origin': 'evidence', 'evidence_id': source_id,
                            'records_path': ['values'], 'columns': [{'key': 'price', 'label': '价格', 'type': 'text'}]}],
                'blocks': [{'type': 'metrics', 'table': '报价', 'row': 0, 'columns': ['price']}],
            })
        for user, source_id in [('bob', eid), ('alice', unused)]:
            with self.assertRaises(Invalid):
                report(user, source_id)
        saved = report('alice', eid)
        _, raw = service.download('alice', saved['id'], session='another-chat')
        self.assertIn('<dd>12.34</dd>', raw.decode())
        self.assertNotIn('999.99', raw.decode())
        _, metadata = service.download('alice', saved['id'], 'metadata')
        self.assertEqual(json.loads(metadata)['sources'][eid]['attempt_id'], attempt['attempt_id'])

    def test_running_failed_old_attempt_and_unused_evidence_are_rejected(self):
        item, attempt = self.start()
        old = self.receipt(attempt)
        with self.assertRaises(Invalid):
            self.bridge.delivery_evidence('alice', 'chat', old)
        failed = self.repo.finish(attempt['attempt_id'], attempt['lease_token'], {
            'status': 'failed', 'error': 'fixture failure',
        })
        with self.assertRaises(Invalid):
            self.bridge.delivery_evidence('alice', 'chat', old)
        self.repo.command('alice', item['execution_id'], 'retry', 'retry', failed['revision'])
        current = self.repo.claim('worker')
        accepted = self.receipt(current)
        unused = self.receipt(current, '12.35')
        self.finish(item, current, accepted)
        for eid in [old, unused, 'invented']:
            with self.assertRaises(Invalid):
                self.bridge.delivery_evidence('alice', 'chat', eid)
        self.assertEqual(self.bridge.delivery_evidence('alice', 'chat', accepted)['attempt_id'], current['attempt_id'])

    def test_cancelled_research_is_not_exported(self):
        item, attempt = self.start()
        eid = self.receipt(attempt)
        self.repo.command('alice', item['execution_id'], 'cancel', 'cancel', 2)
        with self.assertRaises(Invalid):
            self.bridge.delivery_evidence('alice', 'chat', eid)

    def test_original_session_tool_evidence_stays_available(self):
        with raw_connection(self.repo, write=True) as db:
            db.execute('INSERT INTO research_tool_calls(id,principal,session,call_id,tool_id,fingerprint,request,result,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
                       ('direct', 'alice', 'chat', 'call', 'theme_lookup', 'fingerprint', '{}', '{"status":"ok"}', 1))
        self.assertEqual(self.bridge.delivery_evidence('alice', 'chat', 'direct'), {'status': 'ok'})
        with self.assertRaises(Invalid):
            self.bridge.delivery_evidence('alice', 'other', 'direct')
