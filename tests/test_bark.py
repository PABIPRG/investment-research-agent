"""Bark 渠道经真实通知服务和临时数据库验证，拦截所有 HTTP 投递。"""
import json
import unittest
from unittest.mock import patch

import requests
import test_notification_channels as fixtures
from huohuo.contracts import Invalid
from huohuo.notifications.channels import build_adapter
from huohuo.notifications.delivery import DeliveryError
from huohuo.notifications.presentation import external_message
from huohuo.notifications.testing import CONTENT, TITLE


KEY = 'synthetic_bark-device'


class BarkTests(unittest.TestCase):
    setUp = fixtures.ChannelTests.setUp
    tearDown = fixtures.ChannelTests.tearDown
    create = fixtures.ChannelTests.create
    document = fixtures.ChannelTests.document
    result = fixtures.ChannelTests.result

    def settings(self, revision=0, **changes):
        return fixtures.ChannelTests.settings(self, revision) | {
            'channels': ['app', 'bark'], 'external': {'bark': {'device_key': KEY}},
        } | changes

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='')
    @patch('requests.post')
    def test_device_key_is_private_reusable_and_clearable(self, post):
        n = self.core.notifications
        self.assertEqual(n.config('alice')['channels'], ['app'])
        for patch_body in ({}, {'device_key': 'https://api.day.app/key/message'},
                           {'device_key': 'a\nb'}, {'device_key': 'a' * 257},
                           {'device_key': KEY, 'url': 'https://other.invalid'}):
            with self.subTest(patch_body=patch_body), self.assertRaises(Invalid):
                n.save('alice', self.settings(external={'bark': patch_body}))
        config = n.save('alice', self.settings())
        self.assertEqual(config['external']['bark'], {
            'configured': True, 'secret_saved': {'device_key': True}, 'return_link_available': False,
        })
        self.assertFalse(n.config('bob')['external']['bark']['configured'])
        revision = n.channel_revision('alice', 'bark')
        n.save('alice', self.settings(1, external={'bark': {'device_key': ''}}))
        self.assertEqual(n.channel_revision('alice', 'bark'), revision)
        self.assertEqual(n.channel_config('alice', 'bark'), {'device_key': KEY})
        audit = self.core.store._connect().execute('SELECT body FROM notification_config_audit')
        self.assertNotIn(KEY, ''.join(row[0] for row in audit))
        config = n.save('alice', self.settings(2, channels=['app'], external={'bark': {'clear': True}}))
        self.assertFalse(config['external']['bark']['configured'])
        self.assertEqual(n.channel_config('alice', 'bark'), {})
        post.assert_not_called()

    @patch('requests.post')
    def test_group_is_optional_editable_and_private_to_its_owner(self, post):
        n = self.core.notifications
        n.save('alice', self.settings())
        revision = n.channel_revision('alice', 'bark')
        name = '火火 · 第一组 📈'
        def save(version, group):
            return n.save('alice', self.settings(version, external={'bark': {'group': group}}))
        for invalid in (True, 2, None, {}, 'x' * 65, 'a\nb', 'a\tb', '\t', 'a\u2028b', '\u2029', '\x00bad'):
            with self.subTest(invalid=invalid), self.assertRaises(Invalid):
                save(1, invalid)
        saved = save(1, '  ' + name + '  ')
        self.assertEqual(saved['external']['bark']['group'], name)
        self.assertGreater(n.channel_revision('alice', 'bark'), revision)
        self.assertEqual(n.channel_config('alice', 'bark'), {'device_key': KEY, 'group': name})
        self.assertNotIn('group', n.config('bob')['external']['bark'])
        n.save('alice', self.settings(2, external={}))
        self.assertEqual(n.config('alice')['external']['bark']['group'], name)
        audit = self.core.store._connect().execute('SELECT body FROM notification_config_audit')
        for row in audit:
            self.assertNotIn('group', json.loads(row[0])['external']['bark'])
        self.assertNotIn('group', save(3, '  ')['external']['bark'])
        self.assertEqual(n.channel_config('alice', 'bark'), {'device_key': KEY})
        post.assert_not_called()

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fallback.example')
    @patch('requests.post')
    def test_confirmed_test_uses_bark_group_and_fixed_trusted_settings_link(self, post):
        n = self.core.notifications
        with self.core.store.transaction():
            self.core.store.repositories.notifications.set_origin('https://app.example:8443/')
        group = '独立分组 🏷️'
        saved = n.save('alice', self.settings(external={'bark': {'device_key': KEY, 'group': group}}))
        self.assertTrue(saved['external']['bark']['return_link_available'])
        post.return_value.status_code = 200
        post.return_value.json.return_value = {'code': 200}
        prepared = n.tests.prepare('alice', 'chat', {
            'expected_revision': 1, 'request_key': 'group-test', 'channel': 'bark',
        })
        request = {'test_id': prepared['test_id'], 'request_key': 'group-test'}
        with self.assertRaises(Invalid):
            n.tests.send('alice', 'chat', request | {'url': 'https://other.example'})
        post.assert_not_called()
        self.assertEqual(n.tests.send('alice', 'chat', request)['status'], 'accepted')
        self.assertEqual(post.call_args.kwargs['json'], {
            'device_key': KEY, 'title': TITLE, 'body': CONTENT, 'group': group,
            'url': 'https://app.example:8443/huohuo/open#huohuo-view=notifications',
        })
        self.assertNotIn(group, str(n.tests.list('alice')))
        self.assertNotIn('app.example', str(n.tests.list('alice')))

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fixture.example/?token=discard')
    @patch('requests.post')
    def test_confirmed_test_sends_fixed_json_once_and_keeps_target_private(self, post):
        n = self.core.notifications
        n.save('alice', self.settings(quiet_hours={'start': '00:00', 'end': '00:00'}))
        prepared = n.tests.prepare('alice', 'chat', {
            'expected_revision': 1, 'request_key': 'one', 'channel': 'bark',
        })
        self.assertIn('Bark', prepared['target_summary'])
        post.assert_not_called()
        post.return_value.status_code = 200
        post.return_value.json.return_value = {'code': 200, 'message': 'success'}
        request = {'test_id': prepared['test_id'], 'request_key': 'one'}
        result = n.tests.send('alice', 'chat', request)
        self.assertEqual(result['status'], 'accepted')
        self.assertEqual(n.tests.send('alice', 'chat', request), result)
        post.assert_called_once()
        self.assertEqual(post.call_args.args, ('https://api.day.app/push',))
        self.assertEqual(post.call_args.kwargs['json'], {'device_key': KEY, 'title': TITLE, 'body': CONTENT})
        self.assertFalse(post.call_args.kwargs['allow_redirects'])
        self.assertTrue(post.call_args.kwargs['timeout'])
        self.assertNotIn(KEY, json.dumps(n.tests.list('alice')))

    @patch('requests.Session.send')
    def test_manual_failures_never_replay_or_show_transport_secrets(self, send):
        n = self.core.notifications
        n.save('alice', self.settings())
        rejected = requests.Response()
        rejected.status_code = 200
        rejected._content = json.dumps({'code': 400, 'message': KEY}).encode()
        send.side_effect = [rejected, requests.ConnectTimeout(KEY), requests.ReadTimeout(KEY)]
        for index, (status, hint) in enumerate([
            ('failed', '设备密钥'), ('failed', '连接 Bark 超时'), ('unknown', '禁止自动重发'),
        ], 1):
            request_key = f'test-{index}'
            prepared = n.tests.prepare('alice', 'chat', {
                'expected_revision': 1, 'request_key': request_key, 'channel': 'bark',
            })
            body = {'test_id': prepared['test_id'], 'request_key': request_key}
            receipt = n.tests.send('alice', 'chat', body)
            self.assertEqual(receipt['status'], status)
            self.assertIn(hint, receipt['detail'])
            self.assertEqual(n.tests.send('alice', 'chat', body), receipt)
            self.assertEqual(send.call_count, index)
            request = send.call_args.args[0]
            self.assertEqual((request.method, request.url), ('POST', 'https://api.day.app/push'))
            self.assertEqual(request.headers['Content-Type'], 'application/json')
            self.assertNotIn(KEY, str(request.headers))
            self.assertEqual(json.loads(request.body)['device_key'], KEY)
        self.assertNotIn(KEY, json.dumps(n.tests.list('alice')))

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fixture.example')
    @patch('requests.post')
    def test_queue_sends_native_link_once_and_keeps_app_receipt_separate(self, post):
        n = self.core.notifications
        post.return_value.status_code = 200
        post.return_value.json.return_value = {'code': 200}
        n.save('alice', self.settings(external={'bark': {'device_key': KEY, 'group': '火火'}}))
        mandate = self.create()
        self.core.tick()
        self.result()
        n.tick()
        post.assert_called_once()
        payload = post.call_args.kwargs['json']
        self.assertIn('合成', payload['body'])
        self.assertEqual(payload['group'], '火火')
        self.assertNotIn('https://', payload['body'])
        self.assertTrue(payload['url'].startswith('https://fixture.example/huohuo/open#'))
        self.assertIn(mandate['mandate']['mandate_id'], payload['url'])
        self.assertNotIn(KEY, payload['url'])
        self.assertEqual({r['channel']: r['status'] for r in n.list('alice')['items']},
                         {'app': 'delivered', 'bark': 'accepted'})

    def test_plain_text_and_no_link_for_untrusted_origin(self):
        message = {'title': 'A_B', 'body': '变动 (1%) #今天'}
        job = external_message(message, {'attention': 'one'}, 'bark', 'https://example.org/?token=private')
        self.assertEqual(job['title'], message['title'])
        self.assertIn(message['body'], job['content'])
        self.assertIn('动态', job['content'])
        self.assertNotIn('private', str(job))

    @patch('requests.post', side_effect=requests.ReadTimeout(KEY))
    def test_ambiguous_delivery_is_not_replayed_or_logged(self, post):
        n = self.core.notifications
        n.save('alice', self.settings())
        self.create()
        self.core.tick()
        self.result()
        n.tick()
        post.assert_called_once()
        rows = n.list('alice')['items']
        self.assertNotIn(KEY, json.dumps(rows))
        self.assertEqual(next(r['status'] for r in rows if r['channel'] == 'bark'), 'unknown')

    @patch('requests.post')
    def test_changed_device_cancels_pending_retry(self, post):
        n = self.core.notifications
        post.return_value.status_code = 429
        n.save('alice', self.settings())
        self.create()
        self.core.tick()
        self.result()
        row = next(r for r in n.list('alice')['items'] if r['channel'] == 'bark')
        self.assertEqual(row['status'], 'retry')
        n.save('alice', self.settings(1, external={'bark': {'device_key': 'replacement-device'}}))
        self.core.store._connect().execute("UPDATE notification_queue SET eligible_at=0 WHERE channel='bark'")
        n.tick()
        post.assert_called_once()
        row = next(r for r in n.list('alice')['items'] if r['channel'] == 'bark')
        self.assertEqual(row['status'], 'cancelled')

    @patch('requests.post')
    def test_errors_do_not_echo_response_or_claim_success(self, post):
        adapter = build_adapter('bark', {'device_key': KEY})
        for status, data, uncertain, retryable in [
            (400, {'code': 400, 'message': KEY}, False, False),
            (200, {'code': 400, 'message': KEY}, False, False),
            (429, {}, False, True),
            (200, {'code': 429.0}, True, False),
            (408, {}, True, False),
            (302, {'code': 200}, True, False),
            (503, {'code': 200}, True, False),
            (200, {'code': '200'}, True, False),
            (200, [], True, False),
            (200, ValueError(KEY), True, False),
        ]:
            with self.subTest(status=status, data=data):
                post.return_value.status_code = status
                post.return_value.json.side_effect = [data]
                with self.assertRaises(DeliveryError) as raised:
                    adapter.send({'title': TITLE, 'content': CONTENT})
                self.assertEqual(raised.exception.outcome_uncertain, uncertain)
                self.assertEqual(raised.exception.retryable, retryable)
                self.assertNotIn(KEY, str(raised.exception))
