"""Owner-authenticated local API, no browser push service requests."""
import base64
import unittest
import test_strategy_api as fixtures
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives import serialization


class WebPushApi(unittest.TestCase):
    setUp = fixtures.StrategyApi.setUp
    tearDown = fixtures.StrategyApi.tearDown
    call = fixtures.StrategyApi.call

    def test_auth_strict_fields_and_persistent_subscription(self):
        for path in ['/notifications/webpush', '/notifications/webpush/initialize']:
            self.assertEqual(self.call(path, {} if path.endswith('initialize') else None, token='wrong')[0], 403)
        self.assertIsNone(self.call('/notifications/webpush')[1]['public_key'])
        self.assertEqual(self.call('/notifications/webpush/initialize', {'principal':'bob'})[0], 400)
        key = self.call('/notifications/webpush/initialize', {})[1]['public_key']
        self.assertEqual(key, self.call('/notifications/webpush')[1]['public_key'])
        point = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        enc = lambda value: base64.urlsafe_b64encode(value).rstrip(b'=').decode()
        body = {'label':'合成验收设备','origin':'http://127.0.0.1:19991','subscription':{
            'endpoint':'https://fcm.googleapis.com/fcm/send/synthetic',
            'keys':{'p256dh':enc(point),'auth':enc(b'0123456789abcdef')}}}
        self.assertEqual(self.call('/notifications/webpush/subscribe', body|{'principal':'bob'})[0],400)
        status, device = self.call('/notifications/webpush/subscribe', body)
        self.assertEqual(status,200)
        self.assertNotIn('subscription', device)
        self.assertEqual(self.call('/notifications/webpush')[1]['devices'][0],device)
        self.assertEqual(self.call('/notifications/webpush/remove',{'id':device['id']})[0],400)
        self.assertEqual(self.call('/notifications/webpush/remove',{'id':device['id'],'expected_revision':0})[0],409)
        self.assertEqual(self.call('/notifications/webpush/remove',{'id':device['id'],'expected_revision':device['revision']})[1]['status'],'removed')


if __name__ == '__main__': unittest.main()
