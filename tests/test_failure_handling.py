"""失败分支复用真实委托/执行/通知；所有资料与渠道均为合成。"""
import json
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace

import test_followup as fixtures
from huohuo.execution import Conflict
from huohuo.mandates import Mandates


class FailureHandlingTests(unittest.TestCase):
    setUp = fixtures.FollowupTests.setUp
    tearDown = fixtures.FollowupTests.tearDown
    create = fixtures.FollowupTests.create
    document = fixtures.FollowupTests.document
    enable = fixtures.FollowupTests.enable

    def finish_failed(self, code='source_unavailable'):
        job = self.repo.claim('failure-test')
        self.assertIsNotNone(job)
        self.repo.finish(job['attempt_id'], job['lease_token'], {
            'status': 'failed', 'error': '合成来源失败', 'failure_code': code})
        self.core.tick()
        return job



    def test_model_configuration_failure_has_user_action_without_automatic_retry(self):
        m = self.create(); self.core.tick(); job = self.finish_failed('model_configuration')
        h = self.core.get('alice', m['mandate']['mandate_id'])['failure_handling']
        self.assertEqual(self.core.list('alice', summary=True)['items'][0]['failure_handling'], h)
        self.assertEqual(h['reason_code'], 'model_configuration')
        self.assertIn('设置 → 模型', h['next_step'])
        self.assertEqual(h['responsibility'], 'user')
        self.assertEqual(h['recovery_action'], 'retry_baseline')
        self.core.tick(); self.assertIsNone(self.repo.claim('no-implicit-retry'))

    def test_old_unknown_reason_is_preserved_and_reads_never_emit_notifications(self):
        m = self.create(); self.core.tick(); self.finish_failed('unrecognized-old-code')
        mid = m['mandate']['mandate_id']
        self.assertEqual(self.core.get('alice', mid)['failure_handling']['reason_code'], 'unknown')
        before = len(self.core.notifications.list('alice')['items'])
        for _ in range(3): self.core.get('alice', mid)
        self.assertEqual(len(self.core.notifications.list('alice')['items']), before)
        with self.assertRaises(Exception): self.core.get('bob', mid)


    def test_rebuilding_baseline_rejects_a_different_failure_in_the_same_revision(self):
        mandate = self.create()
        self.core.tick()
        latest = self.finish_failed()
        mid = mandate['mandate']['mandate_id']
        body = {'request_key': 'stale-confirmation', 'expected_revision': 1,
                'expected_generation': 0, 'execution_id': '00000000-0000-0000-0000-000000000000'}
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_baseline', body)
        current = self.core.get('alice', mid)
        self.assertEqual(current['generation'], 0)
        self.assertEqual(current['failure_handling']['execution_id'], latest['execution_id'])

    def scheduled_failure(self):
        self.scope = fixtures.QUOTE_SCOPE
        self.now = datetime(2026, 10, 28, 7, 0, tzinfo=timezone.utc).timestamp()
        self.repo.clock = lambda: self.now
        m = self.create(contact_rule={'mode': 'scheduled_delivery', 'time': '15:01', 'trading_days_only': False})
        self.core.tick(); self.assertIsNone(self.repo.claim('before-due'))
        self.now += 61; self.core.tick()
        return m, self.finish_failed()

    def retry_body(self, failed, key='retry-failure'):
        return {'request_key': key, 'expected_revision': 1, 'expected_generation': 0,
                'execution_id': failed['execution_id']}

    def test_explicit_makeup_uses_new_job_and_current_model_admission(self):
        from huohuo.research_partner.model_admission import admit
        m, failed = self.scheduled_failure(); mid = m['mandate']['mandate_id']
        h = self.core.get('alice', mid)['failure_handling']
        self.assertEqual(h['recovery_action'], 'retry_failed')
        body = self.retry_body(failed)
        result = self.core.command('alice', mid, 'retry_failed', body)
        self.assertEqual(self.core.command('alice', mid, 'retry_failed', body), result)
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_failed', self.retry_body(failed, 'another-click'))
        self.core.tick()
        retry = self.repo.claim('makeup'); self.assertIsNotNone(retry)
        self.assertNotEqual(retry['execution_id'], failed['execution_id'])
        server = SimpleNamespace(repo=self.repo, mandates=self.core, config={'principal': 'alice'})
        self.assertEqual(admit(server, retry['attempt_id'], retry['lease_token'], 'prepare')['mode'], 'model')
        self.assertIn('当前资料', retry['question'])
        self.assertIsNone(self.repo.claim('duplicate-makeup'))

    def test_makeup_rejects_wrong_owner_wrong_version_and_ended_mandate(self):
        m, failed = self.scheduled_failure(); mid = m['mandate']['mandate_id']
        with self.assertRaises(Exception): self.core.command('bob', mid, 'retry_failed', self.retry_body(failed))
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_failed', self.retry_body(failed) | {'expected_revision': 2})
        self.core.command('alice', mid, 'end', {'request_key': 'end-failure', 'expected_revision': 1, 'expected_generation': 0})
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_failed', self.retry_body(failed) | {'expected_generation': 1})

    def test_queued_research_is_not_a_failure_and_cannot_be_retried(self):
        m=self.create(); self.core.tick()
        view=self.core.get('alice',m['mandate']['mandate_id'])
        self.assertIsNone(view['failure_handling'])
        self.assertTrue(any(x['status']=='queued' for x in view['executions']))
        with self.assertRaises(Conflict):
            self.core.command('alice',m['mandate']['mandate_id'],'retry_baseline',{
                'request_key':'no-duplicate-queued-job','expected_revision':1,'expected_generation':0})

    def test_expired_makeup_before_routing_creates_no_new_job(self):
        m,failed=self.scheduled_failure(); mid=m['mandate']['mandate_id']
        body = self.retry_body(failed)
        receipt = self.core.command('alice',mid,'retry_failed',body)
        self.now+=3601
        self.core.tick()
        self.assertIsNone(self.repo.claim('expired-route'))
        handling = self.core.get('alice', mid, summary=True)['failure_handling']
        self.assertFalse(handling['recovering'])
        self.assertEqual(handling['recovery_action'], 'retry_failed')
        self.assertIn('过期', handling['next_step'])
        self.assertEqual(self.core.command('alice', mid, 'retry_failed', body), receipt)
        self.core.tick()
        self.assertIsNone(self.repo.claim('old-key'))
        self.core.command('alice', mid, 'retry_failed', self.retry_body(failed, 'confirmed-again'))
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_failed', self.retry_body(failed, 'double-click'))
        # 旧事件仍在台账。即使系统时间回拨，它也不能再代表最新的明确确认。
        old_event = self.core.store._connect().execute(
            "SELECT outbox_id FROM event_outbox WHERE aggregate_id=? AND event_type='mandate.recovery_requested' "
            "ORDER BY rowid LIMIT 1", (mid,)).fetchone()[0]
        self.now -= 3601
        self.assertEqual(self.core.event_router()._route_one(old_event), 0)
        self.now += 3601
        self.core.tick()
        job = self.repo.claim('new-confirmation')
        self.assertIsNotNone(job)
        from huohuo.research_partner.model_admission import admit
        server = SimpleNamespace(repo=self.repo, mandates=self.core, config={'principal': 'alice'})
        self.assertEqual(admit(server, job['attempt_id'], job['lease_token'], 'prepare')['mode'], 'model')
        self.assertIsNone(self.repo.claim('duplicate'))

    def test_routed_makeup_without_a_confirmed_outcome_is_not_reissued(self):
        from huohuo.research_partner.publisher import OutboxPublisher
        m, failed = self.scheduled_failure()
        mid = m['mandate']['mandate_id']
        self.core.command('alice', mid, 'retry_failed', self.retry_body(failed))
        OutboxPublisher(self.core.store).publish()
        self.core.event_router().route()
        db = self.core.store._connect()
        changed = db.execute("UPDATE research_jobs SET status='waiting_data' WHERE mandate_id=? "
                             "AND dedupe_key LIKE 'recovery:%'", (mid,))
        self.assertEqual(changed.rowcount, 1)
        self.now += 3601
        self.assertTrue(self.core.get('alice', mid)['failure_handling']['recovering'])
        with self.assertRaises(Conflict):
            self.core.command('alice', mid, 'retry_failed', self.retry_body(failed, 'new-click'))

    def test_makeup_expiry_before_model_is_fenced(self):
        from huohuo.research_partner.model_admission import admit
        m, failed = self.scheduled_failure(); mid = m['mandate']['mandate_id']
        self.core.command('alice', mid, 'retry_failed', self.retry_body(failed))
        self.core.tick(); retry = self.repo.claim('expired-makeup'); self.assertIsNotNone(retry)
        # 续租本身不延长显式补做事件的一小时有效期。
        self.now += 3601
        self.core.store._connect().execute('UPDATE attempts SET lease_until=? WHERE id=?', (self.now + 30, retry['attempt_id']))
        server = SimpleNamespace(repo=self.repo, mandates=self.core, config={'principal': 'alice'})
        self.assertEqual(admit(server, retry['attempt_id'], retry['lease_token'], 'prepare')['mode'], 'blocked')

    def test_pause_after_makeup_command_before_routing_drops_old_event(self):
        m, failed = self.scheduled_failure(); mid = m['mandate']['mandate_id']
        self.core.command('alice', mid, 'retry_failed', self.retry_body(failed))
        self.core.command('alice', mid, 'pause', {'request_key': 'pause-before-makeup', 'expected_revision': 1, 'expected_generation': 0})
        self.core.tick()
        self.assertIsNone(self.repo.claim('must-not-run'))
        self.assertEqual(len(self.core.get('alice', mid)['executions']), 1)



    def test_interruption_enters_existing_result_outbox_once_and_late_result_is_rejected(self):
        self.enable(); m = self.create(); self.core.tick()
        job = self.repo.claim('crashing-worker')
        self.repo.recover(abandoned=True); self.core.tick()
        view = self.core.get('alice', m['mandate']['mandate_id'])
        self.assertEqual(view['failure_handling']['reason_code'], 'execution_interrupted')
        self.assertEqual(len(self.core.notifications.attention.list('alice')['items']), 1)
        self.assertEqual(self.repo.recover(abandoned=True), 0)
        with self.assertRaises(Conflict):
            self.repo.finish(job['attempt_id'], job['lease_token'], {'status': 'failed', 'error': '迟到回执'})



class UnifiedFailureNoticeTests(unittest.TestCase):
    setUp = FailureHandlingTests.setUp
    tearDown = FailureHandlingTests.tearDown
    create = FailureHandlingTests.create
    document = FailureHandlingTests.document
    enable = FailureHandlingTests.enable
    finish_failed = FailureHandlingTests.finish_failed

    def test_failure_uses_existing_attention_and_never_adds_a_second_decision(self):
        self.enable(); m = self.create(); self.core.tick(); failed = self.finish_failed()
        mid = m['mandate']['mandate_id']; view = self.core.get('alice', mid)
        h = view['failure_handling']
        self.assertEqual(h['execution_id'], failed['execution_id'])
        self.assertEqual(h['recovery_action'], 'retry_baseline')
        notices = self.core.notifications.attention.list('alice')['items']
        self.assertEqual(len(notices), 1)
        self.assertIn(h['reason'], notices[0]['body'])
        self.assertEqual(notices[0]['execution_id'], failed['execution_id'])
        self.assertFalse(any(d['reason_code'] == 'task_attention_required' for d in view['decisions']))
        self.core.tick(); self.core.tick()
        self.assertEqual(len(self.core.notifications.attention.list('alice')['items']), 1)
        self.assertEqual(self.core.notifications.attention.list('bob')['items'], [])
        self.core.command('alice', mid, 'pause', {'request_key':'pause-unified', 'expected_revision':1, 'expected_generation':0})
        self.core.tick()
        self.assertEqual(self.core.notifications.attention.list('alice')['items'], [])
