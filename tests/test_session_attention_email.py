"""真实待办、队列和回执，使用可控时钟与本地收件箱，不连接邮件服务。"""
import unittest
from unittest.mock import Mock

import test_followup as fixtures
from huohuo.notifications.delivery import DeliveryError
from huohuo.notifications.service import Notifications


class SessionEmailTests(unittest.TestCase):
    tearDown = fixtures.FollowupTests.tearDown
    create = fixtures.FollowupTests.create
    document = fixtures.FollowupTests.document
    result = fixtures.FollowupTests.result

    def setUp(self):
        fixtures.FollowupTests.setUp(self)
        self.now = self.repo.clock()
        self.repo.clock = lambda: self.now
        self.mail = Mock()
        self.mail.send.return_value = ('accepted', '合成邮箱受理')
        self.n = self.core.notifications
        self.n.adapters['email'] = self.mail
        self.configure()
        with self.core.store.transaction():
            self.core.store.repositories.notifications.set_origin('https://fixture.example/')

    def configure(self, principal='alice', quiet=None, enabled=True):
        self.n.save(principal, dict(
            expected_revision=self.n.config(principal)['revision'], enabled=enabled,
            channels=['app', 'email'], timezone='Asia/Shanghai', quiet_hours=quiet,
            external={'email': dict(host='smtp.example.invalid', port=587,
                                    sender='test@example.invalid', destination=principal+'@example.invalid')},
        ))

    def sync(self, *calls, session='first', principal='alice'):
        rows = [dict(session_id=session, interaction_id=call,
                     kind={'批准': 'approval', '方案': 'plan-review'}.get(call, 'question'),
                     title='等你处理', body='请核对' + call) for call in calls]
        self.n.attention.sync_sessions(principal, rows, [session])

    def test_answered_on_platform_before_deadline_never_emails(self):
        self.assertIn('5 分钟', self.n.config('alice')['external_status'])
        for i in range(8):
            self.sync(str(i))
            self.n.tick()
            feed = self.n.in_app('alice')['items']
            self.assertEqual(len(feed), 1)
            self.assertEqual(feed[0]['interaction_id'], str(i))
            self.now += 15
        self.sync()
        self.now += 300
        self.n.tick()
        self.assertEqual(self.n.in_app('alice')['items'], [])
        self.mail.send.assert_not_called()

    def test_wait_from_oldest_still_unanswered_then_send_one_per_session_and_owner(self):
        self.configure('bob')
        self.sync('已完成')
        self.now += 40
        self.sync('批准')
        self.sync('另一对话', session='other')
        self.sync('另一用户', principal='bob')
        self.now += 299
        self.sync('批准', '方案', '自选')
        self.sync('另一对话', session='other')
        self.sync('另一用户', principal='bob')
        self.n.tick()
        self.mail.send.assert_not_called()
        self.now += 1
        self.n.tick()
        self.assertEqual(self.mail.send.call_count, 3)
        messages = [c.args[0] for c in self.mail.send.call_args_list]
        first = next(m for m in messages if '请核对批准' in m['content'])
        self.assertIn('3', first['title'])
        self.assertEqual(first['destination'], 'alice@example.invalid')
        self.assertIn('请核对方案', first['content'])
        self.assertIn('请核对自选', first['content'])
        self.assertNotRegex(first['content'], '已完成|另一对话|另一用户')
        self.assertEqual(first['content'].count('session=first'), 1)
        self.assertEqual(sum('session=other' in m['content'] for m in messages), 1)
        self.assertTrue(any('另一用户' in m['content'] and m['destination'] == 'bob@example.invalid'
                            for m in messages))
        self.sync('方案', '自选')
        self.n = Notifications(self.core, {'email': self.mail})
        self.now += 301
        self.sync('方案', '自选')
        self.n.tick()
        self.assertEqual(self.mail.send.call_count, 3)
        for row in self.n.attention.list('alice')['items']:
            self.assertEqual([d['status'] for d in row['deliveries'] if d['channel'] == 'email'],
                             ['accepted'])

    def test_stale_or_snoozed_source_is_excluded_and_quiet_hours_recheck_members(self):
        self.sync('甲', '乙', '稍后')
        self.n.tick()
        later = next(r for r in self.n.attention.list('alice')['items'] if r['interaction_id'] == '稍后')
        self.n.attention.respond('alice', later['id'], 'snooze')
        self.now += 301
        self.n.tick()  # 旧快照不算当前待回答
        self.mail.send.assert_not_called()
        self.configure(quiet={'start': '00:00', 'end': '00:00'})
        self.sync('甲', '乙', '稍后')
        self.n.tick()
        self.mail.send.assert_not_called()
        self.configure()
        self.now += 86401
        self.sync('甲', '稍后', '丙')
        self.n.attention.respond('alice', later['id'], 'snooze')
        self.n.tick()
        self.mail.send.assert_called_once()
        content = self.mail.send.call_args.args[0]['content']
        self.assertIn('请核对甲', content)
        self.assertIn('请核对丙', content)
        self.assertNotRegex(content, '请核对乙|请核对稍后')

    def test_unknown_covers_every_member_even_when_the_first_question_is_answered(self):
        self.sync('甲', '乙')
        self.now += 300
        self.sync('甲', '乙')
        self.mail.send.side_effect = TimeoutError()
        self.n.tick()
        self.mail.send.assert_called_once()
        self.sync('乙')
        self.configure(enabled=False)
        self.n.tick()
        self.configure()
        self.now += 500
        self.sync('乙', '新问题')
        self.n.tick()
        self.mail.send.assert_called_once()
        self.now += 300
        self.sync('乙', '新问题')
        self.mail.send.side_effect = None
        self.n.tick()
        self.assertEqual(self.mail.send.call_count, 2)
        content = self.mail.send.call_args.args[0]['content']
        self.assertIn('请核对新问题', content)
        self.assertNotIn('请核对乙', content)

    def test_mandate_needing_help_still_emails_immediately(self):
        self.sync('正在回答')
        self.create()
        self.core.tick()
        self.result(fail=True)
        self.mail.send.assert_called_once()
        self.assertIn('huohuo-view=mandates', self.mail.send.call_args.args[0]['content'])

    def test_one_claim_includes_younger_members_and_recovery_cannot_replay_them(self):
        self.sync('甲', '乙')
        self.now += 300
        self.sync('甲', '乙', '丙')
        with self.core.store.transaction():
            self.n.attention.enqueue()
        rows = {r['interaction_id']: 'attention:' + r['id'] + ':0'
                for r in self.n.attention.list('alice')['items']}
        self.sync('甲', '丙')  # 领取前刚回答另一题
        self.assertIsNone(self.n.reserve(rows['乙'], 'email'))
        permit = self.n.reserve(rows['甲'], 'email')
        self.assertIn('请核对丙', permit['content'])
        self.assertNotIn('请核对乙', permit['content'])
        self.assertIsNone(self.n.reserve(rows['丙'], 'email'))
        self.now += 301  # 未收到服务商回执即重启
        self.n = Notifications(self.core, {'email': self.mail})
        self.sync('丙')
        self.n.tick()
        self.n.tick()
        self.mail.send.assert_not_called()
        other = self.core.store.repositories.notifications.find(rows['丙'], 'email')
        self.assertEqual(other['status'], 'unknown')
        self.assertEqual(other['permit_id'], permit['permit_id'])

    def test_confirmed_retry_keeps_backoff_and_rechecks_answered_members(self):
        self.sync('甲', '乙')
        self.now += 300
        self.sync('甲', '乙')
        self.mail.send.side_effect = DeliveryError('busy', retryable=True, outcome_uncertain=False)
        self.n.tick()
        self.mail.send.assert_called_once()
        self.mail.send.side_effect = None
        self.now += 59
        self.sync('乙', '丙')
        self.n.tick()
        self.mail.send.assert_called_once()
        self.now += 1
        self.n.tick()
        self.assertEqual(self.mail.send.call_count, 2)
        body = self.mail.send.call_args.args[0]['content']
        self.assertNotIn('请核对甲', body)
        self.assertIn('请核对乙', body)
        self.assertIn('请核对丙', body)

    def test_legacy_queue_cannot_skip_wait_and_disabling_before_due_blocks_email(self):
        self.sync('甲')
        self.n.tick()
        first = self.n.attention.list('alice')['items'][0]
        decision = 'attention:' + first['id'] + ':0'
        self.core.store._connect().execute(
            "UPDATE notification_queue SET eligible_at=0 WHERE decision_id=? AND channel='email'",
            (decision,))
        self.assertIsNone(self.n.reserve(decision, 'email'))
        self.now += 300
        self.sync('甲')
        self.configure(enabled=False)
        self.n.tick()
        self.mail.send.assert_not_called()
        self.sync()
        self.configure()
        self.n.tick()
        self.mail.send.assert_not_called()

    def test_previously_queued_questions_with_different_deadlines_still_form_one_batch(self):
        self.sync('早')
        self.now += 20
        self.sync('早', '晚')
        self.n.tick()
        # 模拟升级前就已逐条排队、本轮尚未发送的邮件。
        self.core.store._connect().execute(
            "UPDATE notification_queue SET eligible_at=0 WHERE channel='email' AND status='queued'")
        self.n.tick()
        self.mail.send.assert_not_called()
        self.now += 280
        self.sync('早', '晚')
        self.n.tick()
        self.mail.send.assert_called_once()
        self.assertIn('请核对晚', self.mail.send.call_args.args[0]['content'])
        self.now += 20
        self.n.tick()
        self.mail.send.assert_called_once()

    def test_large_session_has_one_bounded_summary_and_a_receipt_for_every_item(self):
        calls = [str(i) for i in range(12)]
        self.sync(*calls)
        self.now += 300
        self.sync(*calls)
        self.n.tick()
        self.mail.send.assert_called_once()
        message = self.mail.send.call_args.args[0]
        self.assertIn('12', message['title'])
        self.assertEqual(message['content'].count('请核对'), 8)
        self.assertIn('还有 4 项', message['content'])
        self.assertEqual(message['content'].count('session=first'), 1)
        rows = self.n.attention.list('alice')['items']
        self.assertEqual(len(rows), 12)
        for row in rows:
            self.assertEqual([d['status'] for d in row['deliveries'] if d['channel'] == 'email'],
                             ['accepted'])
