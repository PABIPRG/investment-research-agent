"""Real SQLite and notification policy, synthetic subscriptions, no external requests."""
import base64
import json
import unittest
from unittest.mock import patch
from types import SimpleNamespace
import test_followup as fixtures
from huohuo.contracts import Invalid
from huohuo.execution import Missing, Conflict
from huohuo.notifications.delivery import DeliveryError
from huohuo.notifications.webpush import validate_subscription


class WebPushTests(unittest.TestCase):
    setUp = fixtures.FollowupTests.setUp
    tearDown = fixtures.FollowupTests.tearDown
    create = fixtures.FollowupTests.create
    document = fixtures.FollowupTests.document
    result = fixtures.FollowupTests.result

    def subscribe(self, suffix='one', principal='alice'):
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization
        key = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        enc = lambda value: base64.urlsafe_b64encode(value).rstrip(b'=').decode()
        w = self.core.notifications.webpush
        w.initialize()
        return w.subscribe(principal, {'label': suffix, 'origin': 'https://huohuo.example',
            'subscription': {'endpoint': 'https://fcm.googleapis.com/fcm/send/' + suffix,
                             'keys': {'p256dh': enc(key), 'auth': enc(b'fixture-auth-123')}}})

    def queue(self):
        self.scope = fixtures.QUOTE_SCOPE
        n = self.core.notifications
        n.save('alice', {'expected_revision': 0, 'enabled': True, 'channels': ['app', 'webpush'],
                         'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        self.create(); self.core.tick()
        with patch.object(n, 'tick'):
            self.result()
        return next(r['decision_id'] for r in n.list('alice')['items'] if r['channel'] == 'webpush')

    def test_subscription_isolation_redaction_and_persisted_key(self):
        a = self.subscribe()
        w = self.core.notifications.webpush
        key = w.initialize()['public_key']
        self.assertEqual(key, w.initialize()['public_key'])
        self.assertEqual(w.view('bob')['devices'], [])
        with self.assertRaises(Missing): w.remove('bob', a['id'])
        with self.assertRaises(Conflict): self.subscribe(principal='bob')
        text = json.dumps(w.view('alice'))
        self.assertNotIn('fcm.googleapis.com', text)
        self.assertNotIn('p256dh', text)
        self.assertNotIn('private_key', text)
        w.remove('alice', a['id'])
        self.assertFalse(w.config('alice')['configured'])

    def test_endpoint_and_key_validation(self):
        a = self.subscribe()
        row = self.core.store._connect().execute('SELECT subscription FROM notification_webpush_devices WHERE id=?', (a['id'],)).fetchone()
        valid = json.loads(row[0])
        for endpoint in ['http://fcm.googleapis.com/a', 'https://127.0.0.1/a',
                         'https://fcm.googleapis.com.evil.test/a', 'https://user@fcm.googleapis.com/a',
                         'https://fcm.googleapis.com:8443/a', 'https://web.push.apple.com/a#b']:
            with self.subTest(endpoint=endpoint), self.assertRaises(Invalid):
                validate_subscription({**valid, 'endpoint': endpoint})
        with self.assertRaises(Invalid):
            validate_subscription({**valid, 'keys': {**valid['keys'], 'auth': 'bad'}})

    def test_supported_provider_hosts_use_exact_dns_boundaries(self):
        device = self.subscribe()
        raw = self.core.store._connect().execute('SELECT subscription FROM notification_webpush_devices WHERE id=?', (device['id'],)).fetchone()[0]
        valid = json.loads(raw)
        for host in ['fcm.googleapis.com','jmt17.google.com','updates.push.services.mozilla.com','web.push.apple.com',
                     'region.web.push.apple.com','wns.notify.windows.com']:
            with self.subTest(host=host): validate_subscription({**valid,'endpoint':'https://'+host+'/opaque'})
        for host in ['google.com','jmt17.google.com.evil.test','evilpush.apple.com','push.apple.com.attacker.test','web.push.apple.com@127.0.0.1',
                     'notify.windows.com.attacker.test','push.apple.com','evil.notify.windows.com.evil.test']:
            with self.subTest(host=host), self.assertRaises(Invalid):
                validate_subscription({**valid,'endpoint':'https://'+host+'/opaque'})

    def test_per_device_retry_never_replays_accepted_or_new_device(self):
        one = self.subscribe('one'); two = self.subscribe('two')
        did = self.queue(); calls = []
        def send(subscription, payload, private_key, ttl):
            calls.append(subscription['endpoint'])
            if subscription['endpoint'].endswith('two') and calls.count(subscription['endpoint']) == 1:
                raise DeliveryError('webpush_busy', retryable=True, outcome_uncertain=False)
            self.assertNotIn('合成验收研究结果', json.dumps(payload))
            self.assertTrue(payload['url'].startswith('https://huohuo.example/huohuo/open#'))
            return 201
        n = self.core.notifications; n.webpush.sender = send
        n.tick()
        self.subscribe('late')
        self.core.store._connect().execute("UPDATE notification_queue SET eligible_at=0 WHERE channel='webpush'")
        n.tick(); n.tick()
        self.assertEqual([x.rsplit('/', 1)[-1] for x in calls], ['one', 'two', 'two'])
        self.assertEqual(n.webpush.delivery_counts(did), {'accepted': 2})

    def test_unknown_is_never_resent_and_deleted_target_is_cancelled(self):
        one = self.subscribe('one'); two = self.subscribe('two')
        did = self.queue(); calls = []
        def send(subscription, payload, private_key, ttl):
            calls.append(subscription['endpoint'])
            self.core.notifications.webpush.remove('alice', two['id'])
            raise DeliveryError('webpush_uncertain', retryable=True, outcome_uncertain=True)
        n = self.core.notifications; n.webpush.sender = send
        n.tick(); n.tick()
        self.assertEqual(len(calls), 1)
        self.assertEqual(n.webpush.delivery_counts(did), {'unknown': 1, 'cancelled': 1})

    def test_test_message_binds_device_revision(self):
        a = self.subscribe(); self.queue()
        n = self.core.notifications
        prepared = n.tests.prepare('alice', 'ui', {'channel': 'webpush', 'subscription_id': a['id'],
            'expected_revision': n.config('alice')['revision'], 'request_key': 'test-one'})
        n.webpush.remove('alice', a['id'])
        with self.assertRaises((Invalid, Conflict)):
            n.tests.send('alice', 'ui', {'test_id': prepared['test_id'], 'request_key': 'test-one'})

    def test_stopped_mandate_and_quiet_hours_block_webpush(self):
        self.subscribe(); did = self.queue(); n = self.core.notifications
        cfg = n.config('alice')
        n.save('alice', {'expected_revision': cfg['revision'], 'enabled': True, 'channels': cfg['channels'],
            'timezone': 'Asia/Shanghai', 'quiet_hours': {'start': '00:00', 'end': '00:00'}})
        calls = []; n.webpush.sender = lambda *args: calls.append(args)
        n.tick()
        self.assertEqual(calls, [])
        self.assertEqual(self.core.store._connect().execute("SELECT status FROM notification_queue WHERE decision_id=? AND channel='webpush'", (did,)).fetchone()[0], 'deferred')

    def test_real_encryption_and_signature_never_follow_redirects(self):
        from huohuo.notifications.webpush import send_push
        a = self.subscribe(); db = self.core.store._connect()
        subscription = json.loads(db.execute('SELECT subscription FROM notification_webpush_devices WHERE id=?', (a['id'],)).fetchone()[0])
        private = db.execute('SELECT private_key FROM notification_webpush_keys').fetchone()[0]
        with patch('requests.Session.post', return_value=SimpleNamespace(status_code=201, text='', headers={})) as post:
            self.assertEqual(send_push(subscription, {'title': 'synthetic'}, private, 30), 201)
            self.assertEqual(post.call_count, 1)
            self.assertFalse(post.call_args.kwargs['allow_redirects'])
            self.assertIn('vapid ', post.call_args.kwargs['headers']['Authorization'])
            self.assertNotIn(b'synthetic', post.call_args.kwargs['data'])

    def test_old_expiration_cannot_cancel_resubscribed_device(self):
        a = self.subscribe(); w = self.core.notifications.webpush
        old = w.device('alice', a['id'])
        w.remove('alice', a['id']); new = self.subscribe()
        db = self.core.store._connect()
        db.execute("INSERT INTO notification_webpush_deliveries(decision_id,subscription_id,revision,status,updated_at) VALUES('new-event',?,?,'queued',0)", (new['id'], new['revision']))
        with self.core.store.transaction(): w._deactivate(old, 'expired')
        self.assertEqual(w.device('alice', new['id'])['status'], 'active')
        self.assertEqual(w.delivery_counts('new-event'), {'queued': 1})

    def test_two_ticks_cannot_send_same_device_twice(self):
        import threading
        from concurrent.futures import ThreadPoolExecutor
        self.subscribe(); self.queue(); n = self.core.notifications
        entered = threading.Event(); release = threading.Event(); calls = []
        def send(*args):
            calls.append(1); entered.set(); release.wait(5); return 201
        n.webpush.sender = send
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(n.tick)
            self.assertTrue(entered.wait(5))
            second = pool.submit(n.tick); second.result(timeout=5)
            release.set(); first.result(timeout=5)
        self.assertEqual(calls, [1])

    def test_webpush_test_is_single_use_and_has_local_return_url(self):
        a = self.subscribe(); self.queue(); n = self.core.notifications
        self.core.store._connect().execute("UPDATE notification_webpush_devices SET origin='http://127.0.0.1:19991' WHERE id=?", (a['id'],))
        calls = []
        def send(subscription, payload, key, ttl): calls.append(payload); return 201
        n.webpush.sender = send
        p = n.tests.prepare('alice', 'ui', {'channel':'webpush','subscription_id':a['id'], 'expected_revision':1,'request_key':'single-use'})
        body = {'test_id':p['test_id'],'request_key':'single-use'}
        self.assertEqual(n.tests.send('alice','ui',body)['status'], 'accepted')
        self.assertEqual(n.tests.send('alice','ui',body)['status'], 'accepted')
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]['url'], 'http://127.0.0.1:19991/huohuo/open#huohuo-view=notifications')

    def test_pending_session_attention_reaches_existing_device_once(self):
        self.subscribe(); n = self.core.notifications
        n.save('alice', {'expected_revision':0, 'enabled':True, 'channels':['app','webpush'],
                        'timezone':'Asia/Shanghai', 'quiet_hours':None})
        n.attention.sync_sessions('alice', [dict(session_id='fixture-session', interaction_id='call-1',
            kind='question', title='请确认研究范围', body='请选择报告期')], ['fixture-session'])
        calls = []
        def send(subscription, payload, key, ttl): calls.append(payload); return 201
        n.webpush.sender = send
        n.tick(); n.tick()
        self.assertEqual(len(calls), 1)
        row = self.core.store._connect().execute("SELECT * FROM notification_queue WHERE channel='webpush'").fetchone()
        self.assertEqual(row['status'], 'accepted')
        self.assertGreater(row['created_at'], 0)
        self.assertIn('fixture-session', calls[0]['url'])

    def test_master_can_be_disabled_after_last_device_is_removed(self):
        device = self.subscribe(); n = self.core.notifications
        body = {'expected_revision':0, 'enabled':True, 'channels':['app','webpush'],
                'timezone':'Asia/Shanghai', 'quiet_hours':None}
        n.save('alice', body)
        n.webpush.remove('alice', device['id'])
        self.assertFalse(n.save('alice', {**body, 'expected_revision':1, 'enabled':False})['enabled'])
        with self.assertRaises(Invalid):
            n.save('alice', {**body, 'expected_revision':2})

    def test_keys_devices_and_unknown_receipt_survive_reopen(self):
        from huohuo.execution import Repository
        from huohuo.mandates import Mandates
        device = self.subscribe(); did = self.queue(); n = self.core.notifications
        key = n.webpush.initialize()['public_key']
        n.webpush.sender = lambda *args: (_ for _ in ()).throw(DeliveryError('uncertain', outcome_uncertain=True))
        n.tick()
        self.core.store.close()
        self.repo = Repository(self.repo.path); self.core = Mandates(self.repo, 'test')
        n = self.core.notifications
        self.assertEqual(n.webpush.initialize()['public_key'], key)
        self.assertEqual(n.webpush.device('alice', device['id'])['status'], 'active')
        calls = []; n.webpush.sender = lambda *args: calls.append(args)
        n.tick()
        self.assertEqual(n.webpush.delivery_counts(did), {'unknown':1})
        self.assertEqual(calls, [])


if __name__ == '__main__': unittest.main()
