"""合成委托实际走本地业务库，不采集行情，不执行研究或发送提醒。"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest

from huohuo.contracts import Invalid
from huohuo.execution import Conflict, Repository
from huohuo.mandates import Mandates

SCOPE = dict(entity_id='SEC:CN:A:600519', exchange='SSE', operation='market_quote')
PRICE = dict(mode='condition', condition=dict(type='numeric', metric='price', operator='>=', threshold=105))


class CreatePreflightTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 1000
        self.repo = Repository(Path(tmp.name)/'test.sqlite', clock=lambda: self.now)
        self.core = Mandates(self.repo, 'test')
        self.addCleanup(lambda: self.core.store.close())
        entities = self.core.entities
        entities.directory = lambda: dict(status='ok', rows=[dict(code='600519', name='贵州茅台')],
                                          source={'provider': 'fixture'})
        r = entities.resolve('alice', 'chat', '600519股票')
        chosen = {r['mentions'][0]['mention_id']: SCOPE['entity_id']}
        c = entities.confirm('alice', 'chat', r['snapshot_id'], r['version'], chosen, 'answer')
        self.body = dict(session_id='chat', confirmation_id=c['confirmations'][0]['confirmation_id'],
                         source_message_ref='turn:17', request_key='chat:call-0001', goal='合成价格提醒',
                         scope=SCOPE, contact_note='本地查看', contact_rule=PRICE)

    def counts(self):
        db = self.core.store._connect()
        return {name: db.execute(f'SELECT COUNT(*) FROM "{name}"').fetchone()[0]
                for name, in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}

    def test_preview_and_replay_are_read_only_and_survive_restart(self):
        before = self.counts()
        self.assertEqual(self.core.preflight_create('alice', self.body), {'status': 'ready'})
        self.assertEqual(self.counts(), before)
        first = self.core.create('alice', self.body)
        after = self.counts()
        self.assertEqual(after['mandates'], 1)
        self.assertEqual(after['entity_mandate_receipts'], 1)
        self.now += 3601
        self.core.store.close()
        self.core = Mandates(self.repo, 'test')
        retry = {**self.body, 'request_key': 'chat:call-0002'}
        prior = self.core.preflight_create('alice', retry)
        self.assertEqual(prior['status'], 'saved')
        self.assertEqual(prior['request_key'], self.body['request_key'])
        self.assertEqual(prior['data']['mandate']['mandate_id'], first['mandate']['mandate_id'])
        self.assertEqual(self.core.create('alice', retry)['mandate'], first['mandate'])
        self.assertEqual(self.counts(), after)
        with self.assertRaises(Invalid):
            self.core.preflight_create('alice', dict(retry, source_message_ref='turn:18'))

    def test_same_instruction_and_identical_definition_only(self):
        first = self.core.create('alice', self.body)
        retry = dict(self.body, request_key='chat:next-0002')
        for change in [dict(goal='新目标'), dict(contact_note='另一约定'), dict(source_message_ref='turn:18'),
                       dict(contact_rule=dict(PRICE, condition=dict(PRICE['condition'], threshold=106)))]:
            with self.subTest(change=change):
                self.assertEqual(self.core.preflight_create('alice', retry | change), {'status': 'ready'})
        for principal, change in [('alice', dict(session_id='another')), ('bob', {}), ('alice', dict(confirmation_id='other'))]:
            with self.assertRaises(Invalid):
                self.core.preflight_create(principal, retry | change)
        with self.assertRaises(Conflict):
            self.core.preflight_create('alice', dict(self.body, goal='篡改已保存的调用'))
        self.core.command('alice', first['mandate']['mandate_id'], 'pause',
                          dict(expected_revision=1, expected_generation=0, request_key='chat:pause-001'))
        result = self.core.preflight_create('alice', retry)
        self.assertEqual(result['data']['mandate']['status'], 'paused')
        self.assertEqual(self.counts()['mandates'], 1)

    def test_rejects_bad_scope_rule_and_expired_confirmation_before_and_after_preview(self):
        before = self.counts()
        for change in [dict(scope=dict(SCOPE, entity_id='INDEX:SSE:000001')),
                       dict(scope=dict(SCOPE, operation='company_profile')), dict(goal='   '),
                       dict(contact_note='  '), dict(confirmation_id='forged'),
                       dict(contact_rule=dict(mode='periodic_check', condition=PRICE['condition'])),
                       dict(source_message_ref=''), dict(unknown='ignored')]:
            for operation in (self.core.preflight_create, self.core.create):
                with self.subTest(change=change, operation=operation.__name__), self.assertRaises(Invalid):
                    operation('alice', self.body | change)
        self.assertEqual(self.core.preflight_create('alice', self.body)['status'], 'ready')
        self.now += 3601
        with self.assertRaises(Invalid):
            self.core.create('alice', self.body)
        self.assertEqual(self.counts(), before)

    def test_competing_calls_cannot_insert_two_mandates(self):
        def create(number):
            try:
                return self.core.create('alice', dict(self.body, request_key=f'chat:parallel-{number}'))['mandate']['mandate_id']
            finally:
                self.core.store.close_current_connection()
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(len(set(pool.map(create, range(2)))), 1)
        self.assertEqual(self.counts()['entity_mandate_receipts'], 1)

    def test_unscoped_legacy_requests_only_reuse_their_own_key(self):
        body = {k: v for k, v in self.body.items() if k != 'source_message_ref'}
        first = self.core.create('alice', body)
        self.assertEqual(self.core.preflight_create('alice', body)['data']['mandate'], first['mandate'])
        self.assertEqual(self.core.preflight_create('alice', dict(body, request_key='other-key')), {'status': 'ready'})

    def test_same_legacy_call_survives_upgrade_without_backfilling_a_message(self):
        old = {k: v for k, v in self.body.items() if k != 'source_message_ref'}
        first = self.core.create('alice', old)
        upgraded = dict(self.body, request_key=old['request_key'] + ':turn:17')
        self.assertEqual(self.core.preflight_create('alice', upgraded)['data']['mandate'], first['mandate'])
        self.assertEqual(self.core.create('alice', upgraded)['mandate'], first['mandate'])
        self.assertEqual(self.counts()['mandates'], 1)
        self.assertEqual(self.core.preflight_create('alice', dict(upgraded, goal='新的研究目标')), {'status': 'ready'})
