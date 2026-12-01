"""真实领域库与合成传输；不调用模型或外部通知。"""
import unittest
from unittest.mock import patch
import test_followup as fixtures


class AttentionTests(unittest.TestCase):
    setUp = fixtures.FollowupTests.setUp
    tearDown = fixtures.FollowupTests.tearDown
    create = fixtures.FollowupTests.create
    document = fixtures.FollowupTests.document
    result = fixtures.FollowupTests.result

    def configure(self, channels=None, enabled=True, revision=0):
        return self.core.notifications.save('alice', dict(expected_revision=revision,
            enabled=enabled, channels=channels or ['app'], timezone='Asia/Shanghai',
            quiet_hours=None, external={'wecom': {'key': 'synthetic-only'}}))

    def failed(self):
        self.configure()
        self.create()
        self.core.tick()
        self.result(fail=True)
        return self.core.notifications.attention.list('alice')['items'][0]

    def test_failure_is_pending_on_first_open_and_view_is_not_resolution(self):
        item = self.failed()
        n = self.core.notifications
        feed = n.in_app('alice')
        self.assertTrue(any(row.get('attention_id') == item['id'] for row in feed['items']))
        n.attention.respond('alice', item['id'], 'view')
        self.assertEqual(n.attention.list('alice')['items'][0]['status'], 'pending')
        self.core.tick()
        self.assertEqual(len(n.attention.list('alice')['items']), 1)
        self.assertEqual(n.attention.list('bob')['items'], [])

    def test_snooze_rechecks_and_pause_resolves_without_resending(self):
        item = self.failed()
        n = self.core.notifications
        n.attention.respond('alice', item['id'], 'snooze')
        self.assertFalse(any(r.get('attention_id') == item['id'] for r in n.in_app('alice')['items']))
        m = self.core.get('alice', item['mandate_id'])
        self.core.command('alice', item['mandate_id'], 'pause', dict(request_key='pause-attention',
            expected_revision=m['mandate']['current_revision'], expected_generation=m['generation']))
        self.core.tick()
        self.assertEqual(n.attention.list('alice')['items'], [])

    def test_ignore_persists_across_sync(self):
        item = self.failed()
        n = self.core.notifications
        n.attention.respond('alice', item['id'], 'ignore')
        self.core.tick()
        self.assertEqual(n.attention.list('alice')['items'], [])

    def test_disabled_master_keeps_attention_but_no_prompt(self):
        item = self.failed()
        self.configure(enabled=False, revision=1)
        self.assertEqual(len(self.core.notifications.attention.list('alice')['items']), 1)
        self.assertFalse(any(r.get('attention_id') == item['id'] for r in self.core.notifications.in_app('alice')['items']))

    def test_global_channel_applies_to_existing_mandate_and_unknown_never_replays(self):
        item = self.failed()
        n = self.core.notifications
        self.configure(['app', 'wecom'], revision=1)
        with patch('huohuo.notifications.push.wecom.requests.post', side_effect=TimeoutError()) as post:
            n.tick()
            n.tick()
            self.assertEqual(post.call_count, 1)
            self.configure(['app', 'wecom'], revision=2)
            n.tick()
            self.assertEqual(post.call_count, 1)
        self.assertEqual(self.core.get('alice', item['mandate_id'])['mandate']['current_revision'], 1)

    def test_session_snapshot_only_resolves_observed_sessions(self):
        n = self.core.notifications
        self.configure()
        row = dict(session_id='fixture-session', interaction_id='call-1', kind='question',
                   title='请确认研究范围', body='请选择报告期')
        n.attention.sync_sessions('alice', [row], ['fixture-session'])
        n.tick()
        self.assertEqual(len(n.attention.list('alice')['items']), 1)
        self.assertTrue(any(r.get('session_id')=='fixture-session' for r in n.in_app('alice')['items']))
        n.attention.sync_sessions('alice', [], [])
        self.assertEqual(len(n.attention.list('alice')['items']), 1)
        n.attention.sync_sessions('alice', [], ['fixture-session'])
        self.assertEqual(n.attention.list('alice')['items'], [])

    def test_snooze_has_one_new_round_and_unknown_round_is_never_replayed(self):
        item=self.failed();n=self.core.notifications
        n.attention.respond('alice',item['id'],'snooze','one-snooze-command')
        first=n.attention.list('alice')['items'][0]
        n.attention.respond('alice',item['id'],'snooze','one-snooze-command')
        self.assertEqual(n.attention.list('alice')['items'][0]['snooze_until'],first['snooze_until'])
        with self.core.store.transaction():
            self.core.store._connect().execute('UPDATE notification_attention SET snooze_until=? WHERE id=?',(self.repo.clock()-1,item['id']))
        n.tick();n.tick()
        rows=list(self.core.store._connect().execute('SELECT * FROM notification_queue WHERE attention_id=?',(item['id'],)))
        self.assertEqual(len(rows),2)
        self.assertTrue(all(r['status']=='delivered' for r in rows))

    def test_links_use_operator_origin_and_never_include_login_credentials(self):
        from huohuo.notifications.presentation import product_link,external_message
        target={'huohuo-view':'mandates','mandate':'MND_'+'a'*32,'decision':'DEC_'+'b'*32}
        link=product_link(target,'https://fixture.example/')
        self.assertTrue(link.startswith('https://fixture.example/huohuo/open#'))
        self.assertNotIn('token=',link)
        self.assertIn('decision=DEC_',link)
        for bad in ('http://127.0.0.1:18879','https://u:secret@fixture.example','https://fixture.example/?token=secret','https://fixture.example/report'):
            self.assertIsNone(product_link(target,bad))
        msg=external_message({'title':'提醒','body':'price 已达到提醒条件'},target,'email','https://fixture.example/')
        self.assertIn(link,msg['content'])

    def test_sql_upgrade_preserves_existing_unknown_queue(self):
        import sqlite3
        from pathlib import Path
        db=sqlite3.connect(':memory:')
        db.executescript("CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE contact_decisions(decision_id TEXT PRIMARY KEY);INSERT INTO contact_decisions VALUES('legacy');CREATE TABLE notification_queue(decision_id TEXT,principal TEXT,mandate_id TEXT,revision INTEGER,generation INTEGER,channel TEXT,status TEXT,eligible_at REAL,expires_at REAL,attempts INTEGER,detail TEXT,permit_id TEXT,updated_at REAL,config_revision INTEGER,priority INTEGER,priority_version TEXT,priority_detail TEXT,PRIMARY KEY(decision_id,channel));INSERT INTO notification_queue VALUES('legacy','alice','mandate',1,0,'wecom','unknown',1,9999999999,1,'uncertain','permit',1,1,50,'v1','{}');")
        migration=Path(__file__).resolve().parents[1]/'sidecar/huohuo/research_partner/migrations/023_notification_attention.sql'
        db.executescript((migration.parent/'023_adaptive_notifications.sql').read_text(encoding='utf-8'))
        db.execute("UPDATE notification_queue SET created_at=1,adaptive_threshold=65,adaptive_version='v1:enforce',adaptive_detail='{}'")
        db.executescript(migration.read_text(encoding='utf-8'))
        self.assertEqual(db.execute('SELECT created_at,adaptive_threshold,adaptive_version FROM notification_queue').fetchone(),(1,65,'v1:enforce'))
        self.assertEqual(db.execute('SELECT status,attempts,research_decision_id FROM notification_queue').fetchone(),('unknown',1,'legacy'))
        db.close()

    def test_friendly_price_message_uses_bound_fields_and_has_no_internal_ids(self):
        from huohuo.notifications.presentation import price_message
        msg = price_message('航天电子', 12.79, '<=', 12.8)
        self.assertIn('航天电子', msg['title'])
        self.assertIn('12.79', msg['body'])
        self.assertIn('12.80', msg['body'])
        self.assertNotIn('price=', msg['body'])
        equal = price_message('航天电子', 12.8, '<=', 12.8)
        self.assertNotIn('低于', equal['body'])

    def test_new_research_prompt_is_restored_until_explicitly_viewed(self):
        self.scope=fixtures.QUOTE_SCOPE;self.configure();self.create();self.core.tick();self.result()
        n=self.core.notifications
        row=n.in_app('alice')['items'][0]
        self.assertTrue(row['persistent'])
        self.core.store._connect().execute('UPDATE notification_queue SET updated_at=1')
        self.assertTrue(n.in_app('alice')['items'][0]['persistent'])
        n.acknowledge_app('alice',row['id']);n.acknowledge_app('alice',row['id'])
        self.assertEqual(n.in_app('alice')['items'],[])

    def test_optional_unknown_fields_do_not_block_readable_projection(self):
        import json
        self.scope=fixtures.QUOTE_SCOPE;self.configure();self.create();self.core.tick();self.result()
        db=self.core.store._connect()
        result=json.loads(db.execute('SELECT structured_result_json FROM research_job_results LIMIT 1').fetchone()[0])
        result.update(metrics=None,judgements=None)
        db.execute('UPDATE research_job_results SET structured_result_json=?',(json.dumps(result),))
        self.assertTrue(self.core.notifications.list('alice')['items'][0]['message_body'])

    def test_pending_requirements_are_actionable_before_execution_generation_exists(self):
        from huohuo.research_partner.commands import MandateCreateRequest
        self.configure()
        self.core.service.create(self.core.context('alice'),MandateCreateRequest(goal='请补充研究范围',scope=fixtures.SCOPE,
            subjects=[{'entity_id':fixtures.SCOPE['entity_id']}],requirements=[{'code':'scope','detail':'请选择报告期'}],
            idempotency_key='pending-requirements-test'))
        self.core.notifications.tick()
        self.assertEqual(self.core.notifications.attention.list('alice')['items'][0]['kind'],'requirements')


if __name__ == '__main__':
    unittest.main()


    def test_adaptive_threshold_never_suppresses_pending_intervention(self):
        item=self.failed();n=self.core.notifications
        n.save_adaptive('alice',dict(expected_version=0,mode='enforce',threshold=80,min_threshold=20,max_threshold=80,daily_cap=1,weekly_cap=1))
        n.tick()
        rows=list(self.core.store._connect().execute('SELECT status FROM notification_queue WHERE attention_id=?',(item['id'],)))
        self.assertTrue(rows)
        self.assertTrue(all(r['status']=='delivered' for r in rows))
