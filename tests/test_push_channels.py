"""九种外部渠道通过真实通知服务、队列和临时库，替换 DNS 和最底层 HTTPS 传输。"""
import json
import socket
import unittest
from unittest.mock import patch, Mock
from urllib.parse import parse_qs, urlsplit

import test_notification_channels as fixtures
from huohuo.contracts import Invalid
from huohuo.notifications.channels import build_adapter
from huohuo.notifications.configuration import merge_config
from huohuo.notifications.delivery import DeliveryError, DeliverySuppressed
from huohuo.notifications.testing import TITLE, CONTENT

SECRET = 'test-only'
CONFIGS = {
    'wxpusher': {'spt': 'SPT_syntheticExample'},
    'feishu': {'webhook': 'https://open.feishu.cn/open-apis/bot/v2/hook/fixture-feishu', 'secret': SECRET},
    'telegram': {'bot_token': '123456789:synthetic_Telegram-bot', 'chat_id': '-100123456789'},
    'webhook': {'url': 'https://hooks.example.org:8443/workflow/test?token=private-test', 'token': 'webhookToken'},
    'pushplus': {'token': 'pushPlusFixture'},
    'ntfy': {'topic': 'private-test-topic', 'token': 'ntfyToken'},
    'pushover': {'app_token': 'A' * 30, 'user_key': 'U' * 30},
    'gotify': {'server_url': 'https://notify.example.org/gotify/', 'token': 'gotifyToken'},
    'dingtalk': {'webhook': 'https://oapi.dingtalk.com/robot/send?access_token=fixture-dingtalk', 'secret': SECRET},
}
SUCCESS = {
    'wxpusher': {'code': 1000, 'success': True, 'data': [{'code': 1000}]},
    'feishu': {'code': 0, 'StatusCode': 0},
    'telegram': {'ok': True, 'result': {'message_id': 32}},
    'webhook': None,
    'pushplus': {'code': 200, 'data': 'serial-number'},
    'ntfy': {'id': 'receipt', 'event': 'message', 'topic': CONFIGS['ntfy']['topic']},
    'pushover': {'status': 1, 'request': 'receipt'},
    'gotify': {'id': 123},
    'dingtalk': {'errcode': 0},
}
PUBLIC_IP = '93.184.216.34'
LINK = 'https://app.example.org/huohuo/open#attention=sample'


def response(data, status=200):
    result = Mock(status=status, length=0, headers=Mock(defects=[]))
    result.read.return_value = data if isinstance(data, bytes) else json.dumps(data).encode()
    return result


def addresses(*ips):
    return [(socket.AF_INET6 if ':' in ip else socket.AF_INET, socket.SOCK_STREAM, 6, '', (ip, 443))
            for ip in ips]


class PushChannelTests(unittest.TestCase):
    tearDown = fixtures.ChannelTests.tearDown
    create = fixtures.ChannelTests.create
    document = fixtures.ChannelTests.document
    result = fixtures.ChannelTests.result

    def setUp(self):
        fixtures.ChannelTests.setUp(self)
        self.n = self.core.notifications
        self.dns = self.enterContext(patch('socket.getaddrinfo', return_value=addresses(PUBLIC_IP)))
        self.connect = self.enterContext(patch('huohuo.notifications.push.transport._connect'))
        self.send = self.connect.return_value.request
        self.receive = self.connect.return_value.getresponse
        self.enterContext(patch('socket.socket.connect', side_effect=AssertionError('禁止任何真实连接')))

    def save(self, revision=0, channels=None, external=None):
        return self.n.save('alice', fixtures.ChannelTests.settings(self, revision) | {
            'channels': channels or ['app', *CONFIGS],
            'external': CONFIGS if external is None else external,
        })

    def assert_redacted(self, value):
        value = json.dumps(value)
        for config in CONFIGS.values():
            for secret in config.values():
                self.assertNotIn(secret, value)
        self.assertNotIn('private-test', value)

    def test_private_configuration_roundtrip_clear_and_principal_isolation(self):
        before = self.n.config('alice')
        self.assertEqual(before['channels'], ['app'])
        after = self.save()
        self.assert_redacted(after)
        self.assertEqual(after['channels'], ['app', *CONFIGS])
        self.assertEqual(self.n.config('bob')['channels'], ['app'])
        revisions = {}
        for key, config in CONFIGS.items():
            self.assertTrue(after['external'][key]['configured'])
            self.assertFalse(self.n.config('bob')['external'][key]['configured'])
            for field in config:
                self.assertTrue(after['external'][key]['secret_saved'][field])
            revisions[key] = self.n.channel_revision('alice', key)
        self.save(1, external={c: dict.fromkeys(cfg, '') for c, cfg in CONFIGS.items()})
        for key, config in CONFIGS.items():
            self.assertEqual(self.n.channel_config('alice', key), config)
            self.assertEqual(self.n.channel_revision('alice', key), revisions[key])
        cleared = self.save(2, ['app'], {c: {'clear': True} for c in CONFIGS})
        for key in CONFIGS:
            self.assertFalse(cleared['external'][key]['configured'])
            self.assertEqual(self.n.channel_config('alice', key), {})
        rows = self.core.store._connect().execute('SELECT body FROM notification_config_audit')
        self.assert_redacted([r[0] for r in rows])
        self.dns.assert_not_called()
        self.send.assert_not_called()

    def test_reject_invalid_or_incomplete_credentials_before_saving(self):
        for channel, invalid in [
            ('wxpusher', {'spt': 'AT_unsupported'}), ('telegram', {'chat_id': '-10'}),
            ('telegram', {'bot_token': '1:a', 'chat_id': 'user/123'}),
            ('webhook', {'url': 'https://example.org/hook', 'token': 'abc\r\nextra'}),
            ('feishu', {'webhook': 'https://open.feishu.cn.evil.example/open-apis/bot/v2/hook/token'}),
            ('dingtalk', {'webhook': 'https://oapi.dingtalk.com/robot/send?access_token=t&sign=abc'}),
            ('pushplus', {'token': 'https://example.org/key'}), ('ntfy', {'topic': 'one,two'}),
            ('ntfy', {'topic': 'a' * 65}), ('ntfy', {'topic': 'one', 'server_url': 'https://example.org/?x=1'}),
            ('pushover', {'app_token': 'short', 'user_key': 'u' * 30}),
            ('gotify', {'server_url': 'https://example.org'}), ('gotify', {'token': 'token'}),
            ('webhook', {'token': 'only'}), ('feishu', {'secret': 'only'}),
        ]:
            with self.subTest(channel=channel), self.assertRaises(Invalid):
                self.save(channels=['app'], external={channel: invalid})
        self.assertEqual(self.n.config('alice')['revision'], 0)
        self.dns.assert_not_called()

    def test_new_server_cannot_inherit_previous_server_secrets(self):
        for channel, field in [('webhook', 'url'), ('ntfy', 'server_url'), ('gotify', 'server_url')]:
            old = CONFIGS[channel]
            with self.subTest(channel=channel), self.assertRaises(Invalid):
                merge_config(channel, old, {field: 'https://another.example.org', 'token': ''})
            new = {field: 'https://another.example.org', 'token': 'replacement'}
            if channel == 'ntfy':
                with self.assertRaises(Invalid):
                    merge_config(channel, old, new)
                new['topic'] = 'replacement-topic'
            self.assertEqual(merge_config(channel, old, new), new)
        self.dns.assert_not_called()

    def transmit(self, channel, data, status=200, config=None):
        self.receive.return_value = response(data, status)
        adapter = build_adapter(channel, CONFIGS[channel] if config is None else config)
        adapter.send({'title': TITLE, 'content': CONTENT, 'return_url': LINK,
                      'private_internal': 'must-not-leave'})
        method, path = self.send.call_args.args[:2]
        args = self.send.call_args.kwargs
        self.assertEqual(method, 'POST')
        self.assertNotIn(b'must-not-leave', args['body'])
        self.assertTrue(self.receive.return_value.close.called)
        body = (dict((k, v[0]) for k, v in parse_qs(args['body'].decode()).items())
                if channel == 'pushover' else json.loads(args['body']))
        return path, args['headers'], body

    def test_confirmed_manual_test_each_channel_only_once_no_link_or_secret_in_history(self):
        self.save()
        for index, (key, result) in enumerate(SUCCESS.items(), 1):
            with self.subTest(key=key):
                self.receive.return_value = response(result, 204 if key == 'webhook' else 200)
                p = self.n.tests.prepare('alice', 'chat', {
                    'channel': key, 'request_key': f'case-{index}', 'expected_revision': 1,
                })
                self.assertEqual(self.send.call_count, index - 1)
                req = {k: p[k] for k in ('request_key', 'test_id')}
                receipt = self.n.tests.send('alice', 'chat', req)
                self.assertEqual(receipt['status'], 'accepted')
                self.assertEqual(self.n.tests.send('alice', 'chat', req), receipt)
                self.assertEqual(self.send.call_count, index)
                self.assertNotIn(b'https://', self.send.call_args.kwargs['body'])
        self.assert_redacted(self.n.tests.list('alice'))

    @patch.dict('os.environ', HUOHUO_PUBLIC_URL='https://fixture.example')
    def test_queue_renders_return_links_and_keeps_channels_independent(self):
        self.save()

        def delivery(method, path, **args):
            host = args['headers']['Host']
            lookup = {
                'wxpusher.zjiecode.com': 'wxpusher', 'open.feishu.cn': 'feishu',
                'api.telegram.org': 'telegram', 'hooks.example.org:8443': 'webhook',
                'www.pushplus.plus': 'pushplus', 'ntfy.sh': 'ntfy', 'api.pushover.net': 'pushover',
                'notify.example.org': 'gotify', 'oapi.dingtalk.com': 'dingtalk',
            }
            if host == 'api.telegram.org':
                raise TimeoutError(SECRET)
            self.receive.return_value = response(SUCCESS[lookup[host]], 204 if lookup[host] == 'webhook' else 200)

        self.send.side_effect = delivery
        self.create()
        self.core.tick()
        self.result()
        self.n.tick()
        self.assertEqual(self.send.call_count, 9)
        for call in self.send.call_args_list:
            from urllib.parse import unquote_plus
            raw = unquote_plus(call.kwargs['body'].decode())
            self.assertIn('https://fixture.example/huohuo/open#', raw)
            self.assertNotIn('channel_config', raw)
        rows = self.n.list('alice')['items']
        self.assertEqual({r['channel']: r['status'] for r in rows},
                         dict.fromkeys(CONFIGS, 'accepted') | {'app': 'delivered', 'telegram': 'unknown'})
        self.assert_redacted(rows)

    def test_personal_push_payloads(self):
        path, _, payload = self.transmit('wxpusher', SUCCESS['wxpusher'])
        self.assertEqual(path, '/api/send/message/simple-push')
        self.assertEqual(payload, {**CONFIGS['wxpusher'], 'summary': TITLE, 'contentType': 1,
                                   'content': CONTENT, 'url': LINK})
        path, _, payload = self.transmit('pushplus', SUCCESS['pushplus'])
        self.assertEqual(path, '/send')
        self.assertEqual(payload, {**CONFIGS['pushplus'], 'title': TITLE, 'template': 'txt',
                                   'channel': 'wechat', 'content': CONTENT + '\n\n' + LINK})
        path, headers, payload = self.transmit('pushover', SUCCESS['pushover'])
        self.assertEqual(path, '/1/messages.json')
        self.assertIn('application/x-www-form-urlencoded', headers['Content-Type'])
        self.assertEqual(payload['user'], CONFIGS['pushover']['user_key'])
        self.assertEqual(payload['token'], CONFIGS['pushover']['app_token'])
        self.assertEqual(payload['url'], LINK)
        self.assertEqual(payload['message'], CONTENT)
        self.assertNotIn('priority', payload)

    @patch('time.time', return_value=1700000000)
    def test_chat_payloads_and_signatures(self, _now):
        path, _, payload = self.transmit('feishu', SUCCESS['feishu'])
        self.assertEqual(path, '/open-apis/bot/v2/hook/fixture-feishu')
        self.assertEqual(payload['timestamp'], '1700000000')
        self.assertEqual(payload['sign'], 'r1vXCpf/RWWqnp7i+VDfr462uSBkPLleHFEFsHCWnD0=')
        content = payload['content']['post']['zh_cn']['content']
        self.assertEqual(content[0][0], {'tag': 'text', 'text': CONTENT})
        self.assertEqual(content[1][0]['href'], LINK)
        path, _, payload = self.transmit('dingtalk', SUCCESS['dingtalk'])
        self.assertEqual(parse_qs(urlsplit(path).query), {
            'access_token': ['fixture-dingtalk'], 'timestamp': ['1700000000000'],
            'sign': ['sj6Mrp/E2gPhC/lWdzcviKX0gfmBne++RhSJ1PjziEg='],
        })
        self.assertIn(LINK, payload['text']['content'])
        path, _, payload = self.transmit('telegram', SUCCESS['telegram'])
        self.assertEqual(path, '/bot' + CONFIGS['telegram']['bot_token'] + '/sendMessage')
        self.assertEqual(payload['chat_id'], -100123456789)
        self.assertNotIn('parse_mode', payload)
        self.assertTrue(payload['link_preview_options']['is_disabled'])
        self.assertIn(LINK, payload['text'])

    def test_public_https_only_and_address_pinning(self):
        for invalid in ['http://public.example.org', 'https://x@y.example.org', 'https://localhost',
                        'https://link.local/', 'https://127.1/test', 'https://127.0.0.1/',
                        'https://[::1]/', 'https://[::ffff:192.168.1.1]/', 'https://100.64.0.1/',
                        'https://169.254.169.254/', 'https://example.org#secret', 'https://example.org//host',
                        'https://example.org:0', 'https://example.org\\@example.com']:
            with self.subTest(url=invalid), self.assertRaises(Invalid):
                merge_config('webhook', {}, {'url': invalid})
        self.dns.assert_not_called()
        for ip in ['127.0.0.1', '192.168.3.3', '100.64.0.1', '169.254.169.254', '224.0.0.1',
                   '::1', 'fc00::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::7f00:1']:
            self.dns.return_value = addresses(PUBLIC_IP, ip)
            with self.subTest(address=ip), self.assertRaises((DeliverySuppressed, DeliveryError)):
                self.transmit('webhook', None, 204)
        self.connect.assert_not_called()
        self.dns.reset_mock()
        self.dns.return_value = addresses(PUBLIC_IP)
        path, headers, payload = self.transmit('webhook', None, 204)
        self.dns.assert_called_once()
        self.connect.assert_called_once_with('hooks.example.org', 8443, [PUBLIC_IP])
        self.assertEqual(headers['Host'], 'hooks.example.org:8443')
        self.assertEqual(headers['Authorization'], 'Bearer webhookToken')
        self.assertEqual(path, '/workflow/test?token=private-test')
        self.assertEqual(payload, {'title': TITLE, 'message': CONTENT, 'url': LINK})

    def test_self_hosted_notification_formats(self):
        path, headers, payload = self.transmit('ntfy', SUCCESS['ntfy'])
        self.assertEqual(path, '/')
        self.assertEqual(headers['Authorization'], 'Bearer ntfyToken')
        self.assertEqual(payload, {'topic': CONFIGS['ntfy']['topic'], 'title': TITLE,
                                   'message': CONTENT, 'click': LINK})
        path, headers, _ = self.transmit('ntfy', SUCCESS['ntfy'], config={
            'topic': CONFIGS['ntfy']['topic'], 'server_url': 'https://notify.example.org/prefix'})
        self.assertEqual(path, '/prefix/')
        self.assertNotIn('Authorization', headers)
        path, headers, payload = self.transmit('gotify', SUCCESS['gotify'])
        self.assertEqual(path, '/gotify/message')
        self.assertEqual(headers['X-Gotify-Key'], 'gotifyToken')
        self.assertEqual(payload['extras'], {'client::notification': {'click': {'url': LINK}}})

    def test_uncertain_failed_and_retryable_responses_remain_distinct(self):
        self.transmit('dingtalk', {'errcode': '0', 'errmsg': 'ok'})
        for channel, status, data, outcome in [
            ('webhook', 302, {}, 'unknown'), ('webhook', 408, {}, 'unknown'),
            ('webhook', 401, SECRET, 'failed'), ('webhook', 503, SECRET, 'unknown'),
            ('feishu', 200, {'code': 19021, 'msg': SECRET}, 'failed'),
            ('feishu', 200, {'code': False}, 'unknown'),
            ('feishu', 200, {'code': 11232}, 'retry'),
            ('wxpusher', 200, {'code': 1000, 'data': []}, 'unknown'),
            ('wxpusher', 200, {'code': 1000, 'data': [{'code': 1002}]}, 'failed'),
            ('wxpusher', 200, {'code': 1000, 'data': [{'code': 1000}, {'code': 1002}]}, 'unknown'),
            ('telegram', 200, {'ok': True}, 'unknown'),
            ('telegram', 200, {'ok': False, 'error_code': 403}, 'failed'),
            ('pushplus', 200, {'code': 200}, 'unknown'), ('pushplus', 200, {'code': 905}, 'failed'),
            ('pushplus', 200, {'code': 403}, 'failed'), ('pushplus', 200, {'code': 500}, 'unknown'),
            ('pushplus', 200, {'code': 888}, 'failed'),
            ('ntfy', 200, {'id': 'x', 'event': 'message', 'topic': 'another'}, 'unknown'),
            ('ntfy', 200, b'bad JSON', 'unknown'), ('ntfy', 429, {}, 'retry'),
            ('pushover', 429, {}, 'failed'), ('pushover', 200, {'status': True}, 'unknown'),
            ('gotify', 200, {'id': True}, 'unknown'), ('gotify', 204, {}, 'unknown'),
            ('dingtalk', 200, {'errcode': 310000}, 'failed'),
            ('dingtalk', 200, {'errcode': '310000'}, 'failed'),
            ('dingtalk', 200, {'errcode': '410100'}, 'retry'),
            ('dingtalk', 200, {'errcode': '-1'}, 'retry'),
            ('dingtalk', 200, {'errcode': False}, 'unknown'),
            ('dingtalk', 200, {'errcode': ' 0'}, 'unknown'),
            ('dingtalk', 200, {'errcode': '０'}, 'unknown'),
            ('dingtalk', 200, {'errcode': 0.0}, 'unknown'),
            ('dingtalk', 200, {'errcode': 410100}, 'retry'),
        ]:
            with self.subTest(channel=channel, data=data):
                with self.assertRaises(DeliveryError) as caught:
                    self.transmit(channel, data, status)
                exc = caught.exception
                self.assertNotIn(SECRET, str(exc))
                self.assertEqual('unknown' if exc.outcome_uncertain else 'retry' if exc.retryable else 'failed', outcome)

    def test_provider_retry_after_is_a_lower_bound_and_changed_target_cancels(self):
        self.save(channels=['app', 'telegram', 'dingtalk', 'webhook'])

        def limited(method, path, **kwargs):
            host = kwargs['headers']['Host']
            if host == 'api.telegram.org':
                r = response({'ok': False, 'error_code': 429, 'parameters': {'retry_after': 900}}, 429)
            elif host == 'oapi.dingtalk.com':
                r = response({'errcode': 130101})
            else:
                r = response({}, 429)
            r.getheader.return_value = '180'
            self.receive.return_value = r

        self.send.side_effect = limited
        self.create()
        self.core.tick()
        before = self.repo.clock()
        self.result()
        db = self.core.store._connect()
        delays = dict(db.execute("SELECT channel,eligible_at FROM notification_queue WHERE status='retry'"))
        for channel, delay in {'telegram': 900, 'dingtalk': 600, 'webhook': 180}.items():
            self.assertGreaterEqual(delays[channel], before + delay)
        self.save(1, ['app','telegram','dingtalk','webhook'], {'telegram': {'chat_id': '@new_target'}})
        db.execute("UPDATE notification_queue SET eligible_at=0 WHERE channel='telegram'")
        self.n.tick()
        self.assertEqual(self.send.call_count, 3)
        self.assertEqual(db.execute("SELECT status FROM notification_queue WHERE channel='telegram'").fetchone()[0],
                         'cancelled')
