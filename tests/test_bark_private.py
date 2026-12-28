"""Bark 双入口使用隔离 SQLite。所有 DNS、网络连接和代理请求均由测试拦截。"""
import base64
import json
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives import padding
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import test_notification_channels as fixtures
import test_push_channels as push
from huohuo.contracts import Invalid
from huohuo.execution import Conflict
from huohuo.notifications.channels import build_adapter
from huohuo.notifications.configuration import merge_config
from huohuo.notifications.delivery import DeliveryError, DeliverySuppressed
from huohuo.notifications.testing import TITLE, CONTENT


KEY = 'synthetic-bark-key'
SERVER = 'https://bark.example.org:8443/service/'
AUTH = dict(auth='basic', auth_username='synthetic-user', auth_password='synthetic:password')
ENCRYPT = dict(encryption='aes-256-gcm', encryption_key='synthetic-encryption-key-1234567')
CUSTOM = dict(device_key=KEY, server='custom', server_url=SERVER, **AUTH, **ENCRYPT)
JOB = dict(title='火火 · 价格提醒', content='合成中文消息 📈', return_url=push.LINK)


def decode(payload, settings):
    key = settings['encryption_key'].encode()
    data = base64.b64decode(payload['ciphertext'], validate=True)
    mode = settings['encryption'].split('-')[-1]
    if mode == 'gcm':
        assert len(payload['iv']) == 12
        raw = AESGCM(key).decrypt(payload['iv'].encode(), data, None)
    else:
        block = modes.CBC(payload['iv'].encode()) if mode == 'cbc' else modes.ECB()
        cipher = Cipher(algorithms.AES(key), block).decryptor()
        unpad = padding.PKCS7(128).unpadder()
        raw = unpad.update(cipher.update(data) + cipher.finalize()) + unpad.finalize()
    return json.loads(raw)


class PrivateBarkTests(unittest.TestCase):
    tearDown = fixtures.ChannelTests.tearDown
    create = fixtures.ChannelTests.create
    result = fixtures.ChannelTests.result
    document = fixtures.ChannelTests.document

    def setUp(self):
        push.PushChannelTests.setUp(self)
        self.official = self.enterContext(patch('requests.post'))
        self.official.return_value.status_code = 200
        self.official.return_value.json.return_value = {'code': 200}
        self.receive.side_effect = lambda: push.response({'code': 200})

    def save(self, revision, values, enabled=True):
        return self.n.save('alice', fixtures.ChannelTests.settings(self, revision) | {
            'channels': ['app', 'bark'] if enabled else ['app'], 'external': {'bark': values},
        })

    def private(self, data):
        for value in (SERVER.rstrip('/'), KEY, AUTH['auth_username'], AUTH['auth_password'], ENCRYPT['encryption_key']):
            self.assertNotIn(value, str(data))

    def test_save_no_network_redaction_reopen_switch_and_clear(self):
        view = self.save(0, CUSTOM)
        self.private(view)
        self.assertEqual(view['external']['bark']['encryption'], 'aes-256-gcm')
        self.assertTrue(view['external']['bark']['secret_saved']['server_url'])
        self.assertFalse(self.n.config('bob')['external']['bark']['configured'])
        rev = self.n.channel_revision('alice', 'bark')
        self.save(1, dict.fromkeys(('device_key', 'server_url', 'auth_username', 'auth_password', 'encryption_key'), ''))
        self.assertEqual(self.n.channel_revision('alice', 'bark'), rev)
        for change in (
            {'server': 'official'},
            {'server_url': 'https://other.example.org'},
            {'server_url': 'https://other.example.org', 'device_key': 'new', **ENCRYPT},
            {'auth_username': 'changed'},
            {'encryption': 'aes-256-cbc'},
            {'device_key': 'other'},
        ):
            with self.subTest(fields=list(change)), self.assertRaises(Invalid):
                self.save(2, change)
        self.assertEqual(self.n.config('alice')['revision'], 2)
        self.save(2, {'server': 'official', 'device_key': 'new', 'encryption': 'none'})
        self.assertEqual(self.n.channel_config('alice', 'bark'), {'device_key': 'new'})
        self.save(3, CUSTOM)
        self.save(4, {'auth': 'none', 'encryption': 'none'})
        stored = self.n.channel_config('alice', 'bark')
        self.assertEqual(set(stored), {'server', 'server_url', 'device_key'})
        self.save(5, {'clear': True}, enabled=False)
        self.assertEqual(self.n.channel_config('alice', 'bark'), {})
        audit = self.core.store._connect().execute('SELECT body FROM notification_config_audit')
        self.private(''.join(row[0] for row in audit))
        self.dns.assert_not_called()
        self.official.assert_not_called()

    def test_reject_invalid_settings_no_fallback(self):
        for change in (
            {'server_url': ''}, {'server_url': 'http://example.org'},
            {'server_url': 'https://user:pass@example.org'}, {'server_url': 'https://127.0.0.1'},
            {'server_url': 'https://[::1]'}, {'server_url': 'https://notify.example.org?token=fixture'},
            {'server_url': 'https://notify.example.org/path/%2e./other'},
            {'server_url': 'https://api.day.app'}, {'server': 'official'}, {'server': 'other'},
            {'auth': 'none'}, {'auth_username': 'x:y'}, {'auth_password': ''},
            {'encryption': 'unknown'}, {'encryption': 'none'}, {'encryption': ''},
            {'encryption_key': 'x' * 31}, {'encryption_key': '汉' * 32},
            {'encryption_key': ''}, {'encryption_key': True}, {'iv': 'fixed'},
        ):
            config = CUSTOM | change
            with self.subTest(fields=list(change)):
                with self.assertRaises(Invalid):
                    merge_config('bark', {}, config)
                with self.assertRaises((DeliverySuppressed, DeliveryError)):
                    build_adapter('bark', config).send(JOB)
        self.dns.assert_not_called()
        self.official.assert_not_called()

    def test_switch_to_official_explicitly_clears_basic_auth_and_replaces_keys(self):
        self.save(0, CUSTOM)
        # 表单把切回官方和关闭 Basic 作为同一次修改，保留加密模式。
        change = {'server': 'official', 'auth': 'none', 'device_key': 'official-device'}
        with self.assertRaises(Invalid):
            self.save(1, change)
        view = self.save(1, change | {'encryption_key': 'z' * 32})
        self.private(view)
        stored = self.n.channel_config('alice', 'bark')
        self.assertEqual(stored, {'device_key': 'official-device', 'encryption': 'aes-256-gcm',
                                  'encryption_key': 'z' * 32})
        build_adapter('bark', stored).send(JOB)
        self.dns.assert_not_called()
        self.official.assert_called_once()
        request = self.official.call_args
        self.assertEqual(request.args, ('https://api.day.app/push',))
        self.assertNotIn('Authorization', request.kwargs.get('headers', {}))
        wire = request.kwargs['json']
        self.assertEqual(wire['device_key'], 'official-device')
        self.assertEqual(decode(wire, stored), {'title': JOB['title'], 'body': JOB['content'], 'url': push.LINK})

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fixture.example')
    def test_custom_prefix_basic_auth_ciphertext_only_and_test_confirmation(self):
        self.save(0, CUSTOM | {'group': '火火 · 策略'})
        prepared = self.n.tests.prepare('alice', 'session', {
            'expected_revision': 1, 'request_key': 'custom-test', 'channel': 'bark',
        })
        self.assertIn('自建', prepared['target_summary'])
        self.assertIn('加密', prepared['target_summary'])
        self.dns.assert_not_called()
        body = {'test_id': prepared['test_id'], 'request_key': 'custom-test'}
        receipt = self.n.tests.send('alice', 'session', body)
        self.assertEqual(receipt['status'], 'accepted')
        self.assertIn('请在 iPhone 上核对解密后的测试文案', receipt['detail'])
        self.assertEqual(self.n.tests.send('alice', 'session', body), receipt)
        self.private(self.n.tests.list('alice'))
        self.send.assert_called_once()
        self.assertEqual(self.connect.call_args.args[:2], ('bark.example.org', 8443))
        self.assertEqual(self.send.call_args.args, ('POST', '/service/push'))
        request = self.send.call_args.kwargs
        self.assertEqual(request['headers']['Authorization'],
                         'Basic ' + base64.b64encode(b'synthetic-user:synthetic:password').decode())
        wire = json.loads(request['body'])
        self.assertEqual(set(wire), {'device_key', 'ciphertext', 'iv'})
        self.assertEqual(wire['device_key'], KEY)
        self.assertEqual(decode(wire, CUSTOM), {
            'title': TITLE, 'body': CONTENT, 'group': '火火 · 策略',
            'url': 'https://fixture.example/huohuo/open#huohuo-view=notifications',
        })
        self.official.assert_not_called()

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fixture.example')
    def test_real_queue_encrypts_return_link_and_never_resends_after_change(self):
        self.save(0, CUSTOM | {'group': '火火 · 委托'})
        self.receive.side_effect = [push.response({}, status=429)]
        mandate = self.create()
        self.core.tick()
        self.result()
        wire = json.loads(self.send.call_args.kwargs['body'])
        self.assertEqual(set(wire), {'device_key', 'ciphertext', 'iv'})
        message = decode(wire, CUSTOM)
        self.assertIn('合成', message['body'])
        self.assertEqual(message['group'], '火火 · 委托')
        self.assertIn(mandate['mandate']['mandate_id'], message['url'])
        self.save(1, {'encryption_key': 'z' * 32})
        self.core.store._connect().execute("UPDATE notification_queue SET eligible_at=0 WHERE channel='bark'")
        self.n.tick()
        self.send.assert_called_once()
        rows = self.n.list('alice')['items']
        self.assertEqual(next(r for r in rows if r['channel'] == 'bark')['status'], 'cancelled')
        self.private(rows)

    def test_official_encryption_and_fresh_iv(self):
        for mode in ('gcm', 'cbc', 'ecb'):
            for bits in (128, 192, 256):
                config = dict(device_key=KEY, encryption=f'aes-{bits}-{mode}', encryption_key='x' * (bits // 8), group='测试 🔔')
                adapter = build_adapter('bark', config)
                ivs = set()
                for _ in range(2):
                    adapter.send(JOB)
                    request = self.official.call_args
                    self.assertEqual(request.args, ('https://api.day.app/push',))
                    wire = request.kwargs['json']
                    fields = {'device_key', 'ciphertext'} | ({'iv'} if mode != 'ecb' else set())
                    self.assertEqual(set(wire), fields)
                    self.assertEqual(decode(wire, config), {
                        'title': JOB['title'], 'body': JOB['content'], 'url': push.LINK, 'group': '测试 🔔',
                    })
                    ivs.add(wire.get('iv'))
                if mode != 'ecb':
                    self.assertEqual(len(ivs), 2)

    def test_custom_plain_no_basic_auth_and_redirect_not_followed(self):
        config = {'server': 'custom', 'server_url': SERVER, 'device_key': KEY}
        self.receive.side_effect = [push.response({'code': 200}, status=302)]
        with self.assertRaises(DeliveryError) as error:
            build_adapter('bark', config).send(JOB)
        self.assertTrue(error.exception.outcome_uncertain)
        self.send.assert_called_once()
        self.assertNotIn('Authorization', self.send.call_args.kwargs['headers'])
        self.assertEqual(json.loads(self.send.call_args.kwargs['body']),
                         {'device_key': KEY, 'title': JOB['title'], 'body': JOB['content'], 'url': push.LINK})
        self.official.assert_not_called()

    def test_unsafe_dns_and_crypto_error_do_not_send(self):
        self.dns.return_value = push.addresses(push.PUBLIC_IP, '127.0.0.1')
        with self.assertRaises(DeliveryError) as blocked:
            build_adapter('bark', CUSTOM).send(JOB)
        self.assertEqual(blocked.exception.code, 'push_unsafe_target')
        with patch.object(AESGCM, 'encrypt', side_effect=RuntimeError(ENCRYPT['encryption_key'])):
            with self.assertRaises(DeliveryError) as failure:
                build_adapter('bark', CUSTOM).send(JOB)
        self.assertFalse(failure.exception.retryable or failure.exception.outcome_uncertain)
        self.private(failure.exception)
        self.connect.assert_not_called()
        self.official.assert_not_called()

    def test_custom_errors_keep_receipts_private_and_unknown_distinct(self):
        self.save(0, CUSTOM)
        for status, data, outcome, hint in (
            (401, {}, 'failed', '访问认证失败'),
            (200, {'code': 403}, 'failed', '访问认证失败'),
            (200, {'code': 400}, 'failed', '设备密钥'),
            (200, {'code': '200'}, 'unknown', '禁止自动重发'),
            (200, {}, 'unknown', '禁止自动重发'),
            (502, {'code': 200}, 'unknown', '禁止自动重发'),
        ):
            with self.subTest(status=status, data=data):
                self.receive.side_effect = [push.response(data | {'message': str(CUSTOM)}, status)]
                key = f'error-{self.send.call_count}'
                prepared = self.n.tests.prepare('alice', 'session', {
                    'expected_revision': 1, 'request_key': key, 'channel': 'bark',
                })
                body = {'test_id': prepared['test_id'], 'request_key': key}
                result = self.n.tests.send('alice', 'session', body)
                self.assertEqual(result['status'], outcome)
                self.assertIn(hint, result['detail'])
                self.assertEqual(self.n.tests.send('alice', 'session', body), result)
                self.private(result)
        self.assertEqual(self.send.call_count, 6)
        self.official.assert_not_called()

    def test_custom_rate_limit_respects_server_delay_and_bound(self):
        for delay, retryable in ((120, True), (86401, False)):
            response = push.response({}, 429)
            response.getheader.return_value = str(delay)
            self.receive.side_effect = [response]
            with self.assertRaises(DeliveryError) as failure:
                build_adapter('bark', CUSTOM).send(JOB)
            self.assertEqual(failure.exception.retryable, retryable)
            self.assertEqual(failure.exception.retry_after, delay)
            self.assertFalse(failure.exception.outcome_uncertain)

    def test_outdated_confirmation_cannot_retarget(self):
        self.save(0, CUSTOM)
        prepared = self.n.tests.prepare('alice', 'session', {
            'expected_revision': 1, 'request_key': 'old', 'channel': 'bark',
        })
        self.save(1, {'encryption': 'none'})
        with self.assertRaises(Conflict):
            self.n.tests.send('alice', 'session', {'test_id': prepared['test_id'], 'request_key': 'old'})
        self.connect.assert_not_called()
        self.official.assert_not_called()
