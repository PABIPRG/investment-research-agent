"""Device subscriptions and transport receipts owned by the notification domain.

Endpoints and encryption material never appear in public projections or exception details.
"""
import base64
import hashlib
import json
import math
import re
import uuid
from collections import Counter
from urllib.parse import urlsplit, urlencode

from ..contracts import Invalid, canonical
from ..execution import Conflict, Missing
from .delivery import DeliveryError
from .presentation import product_link


def _decode(value, length):
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]+={0,2}', value):
        raise Invalid('浏览器订阅密钥格式无效')
    try:
        raw = base64.b64decode(value.rstrip('=') + '=' * (-len(value.rstrip('=')) % 4), altchars=b'-_', validate=True)
    except (ValueError, TypeError):
        raise Invalid('浏览器订阅密钥格式无效') from None
    if len(raw) != length:
        raise Invalid('浏览器订阅密钥长度无效')
    return raw


def validate_subscription(value):
    if not isinstance(value, dict) or set(value) - {'endpoint', 'keys', 'expirationTime'} or not {'endpoint', 'keys'} <= set(value):
        raise Invalid('浏览器订阅字段无效')
    endpoint = value['endpoint']
    if not isinstance(endpoint, str) or len(endpoint) > 4096 or any(ord(c) <= 32 for c in endpoint):
        raise Invalid('浏览器推送地址无效')
    try:
        url = urlsplit(endpoint)
        host = url.hostname or ''
        # WebKit documents *.push.apple.com, not only web.push.apple.com.
        allowed = host in {'fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com'} or (
            host.endswith(('.push.apple.com', '.notify.windows.com'))
            and re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]+', host))
        if url.scheme != 'https' or not allowed or url.port not in (None, 443) or url.username or url.password or url.fragment:
            raise ValueError()
    except ValueError:
        raise Invalid('不支持该推送服务地址，请使用受支持的浏览器') from None
    keys = value['keys']
    if not isinstance(keys, dict) or set(keys) != {'p256dh', 'auth'}:
        raise Invalid('浏览器订阅密钥字段无效')
    point = _decode(keys['p256dh'], 65)
    _decode(keys['auth'], 16)
    from cryptography.hazmat.primitives.asymmetric import ec
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), point)
    except ValueError:
        raise Invalid('浏览器订阅公钥无效') from None
    expiry = value.get('expirationTime')
    if expiry is not None and (type(expiry) not in (int, float) or not math.isfinite(expiry) or expiry <= 0):
        raise Invalid('浏览器订阅有效期无效')
    return {'endpoint': endpoint, 'keys': dict(keys), 'expirationTime': expiry}


def validate_origin(value):
    try:
        parsed = urlsplit(value)
        if (not isinstance(value, str) or len(value) > 500 or not parsed.hostname
                or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment
                or any(ord(c) <= 32 for c in value)
                or (parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in {'localhost', '127.0.0.1', '::1'}))):
            raise ValueError()
        parsed.port
    except (ValueError, TypeError, AttributeError):
        raise Invalid('浏览器推送需要 HTTPS 或本机安全入口') from None
    return value


def send_push(subscription, payload, private_key, ttl):
    """Use maintained RFC encryption/signing; never follow redirects or retry implicitly."""
    import requests
    from pywebpush import webpush, WebPushException

    class PushSession(requests.Session):
        def post(self, url, **kwargs):
            kwargs['allow_redirects'] = False
            return super().post(url, **kwargs)

    try:
        with PushSession() as session:
            # Do not inherit ambient proxy credentials or .netrc authentication.
            session.trust_env = False
            response = webpush(subscription_info=subscription, data=canonical(payload),
                vapid_private_key=private_key,
                vapid_claims={'sub': 'https://github.com'},
                ttl=ttl, timeout=10, requests_session=session)
            return response.status_code
    except WebPushException as exc:
        response = getattr(exc, 'response', None)
        if response is not None:
            return response.status_code
        raise DeliveryError('webpush_unknown', retryable=False, outcome_uncertain=True) from None
    except requests.exceptions.ConnectTimeout:
        raise DeliveryError('webpush_connect_timeout', retryable=True, outcome_uncertain=False) from None
    except requests.exceptions.SSLError:
        raise DeliveryError('webpush_tls_failed', retryable=False, outcome_uncertain=False) from None
    except requests.exceptions.RequestException:
        raise DeliveryError('webpush_unknown', retryable=False, outcome_uncertain=True) from None


class WebPush:
    def __init__(self, owner):
        self.owner = owner
        self.store = owner.store
        self.clock = owner.core.repo.clock
        self.sender = send_push

    def initialize(self):
        with self.store.transaction():
            db = self.store.repositories
            row = db.webpush.public_key()
            if not row:
                from cryptography.hazmat.primitives.asymmetric import ec
                from cryptography.hazmat.primitives import serialization
                key = ec.generate_private_key(ec.SECP256R1())
                private = key.private_bytes(serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
                public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
                enc = lambda raw: base64.urlsafe_b64encode(raw).rstrip(b'=').decode()
                db.webpush.initialize(enc(private), enc(public))
                return {'public_key': enc(public)}
            return {'public_key': row[0]}

    @staticmethod
    def public(row):
        return {key: row[key] for key in ('id', 'label', 'origin', 'endpoint_hash', 'status', 'revision', 'created_at', 'updated_at')}

    def config(self, principal):
        count = self.store.repositories.webpush.active_count(principal)[0]
        return {'configured': count > 0, 'device_count': count, 'secret_saved': {}}

    def view(self, principal):
        key = self.store.repositories.webpush.public_key()
        devices = self.store.repositories.webpush.devices(principal)
        cfg = self.owner.config(principal)
        return {'public_key': key[0] if key else None, 'devices': [self.public(row) for row in devices],
                'enabled': cfg['enabled'] and 'webpush' in cfg['channels']}

    def subscribe(self, principal, body):
        if not isinstance(body, dict) or set(body) != {'subscription', 'origin', 'label'}:
            raise Invalid('设备订阅参数无效')
        subscription = validate_subscription(body['subscription'])
        origin = validate_origin(body['origin'])
        label = body['label']
        if not isinstance(label, str) or not 1 <= len(label.strip()) <= 80 or any(ord(c) < 32 for c in label):
            raise Invalid('设备名称需为 1～80 个字符')
        if subscription['expirationTime'] is not None and subscription['expirationTime'] / 1000 <= self.clock():
            raise Invalid('浏览器订阅已过期，请重新订阅')
        identity = hashlib.sha256(subscription['endpoint'].encode()).hexdigest()
        with self.store.transaction():
            db = self.store.repositories
            if not db.webpush.initialized():
                raise Invalid('请先初始化浏览器推送')
            row = db.webpush.by_endpoint(identity)
            if row and row['principal'] != principal:
                raise Conflict('该浏览器订阅已绑定另一身份，请先取消原订阅')
            now = self.clock()
            encoded = canonical(subscription)
            if (not row or row['status'] != 'active') and db.webpush.active_count(principal)[0] >= 20:
                raise Invalid('最多启用 20 台浏览器设备，请先移除不再使用的设备')
            if row:
                if row['origin'] != origin:
                    raise Conflict('订阅来源已变化，请先在原入口取消订阅')
                changed = row['status'] != 'active' or row['subscription'] != encoded
                db.webpush.renew(
                    encoded, label.strip(), int(changed), now, now if changed else row['activated_at'],
                    row['id'],
                )
                ident = row['id']
            else:
                ident = 'WPS_' + uuid.uuid4().hex
                db.webpush.register(
                    identifier=ident,
                    principal=principal,
                    endpoint_hash=identity,
                    subscription=encoded,
                    origin=origin,
                    label=label.strip(),
                    created_at=now,
                    updated_at=now,
                    activated_at=now,
                )
            return self.public(db.webpush.find(ident))

    def device(self, principal, ident):
        if not isinstance(ident, str) or not re.fullmatch(r'WPS_[a-f0-9]{32}', ident):
            raise Invalid('设备标识无效')
        row = self.store.repositories.webpush.owned(ident, principal)
        if not row:
            raise Missing('设备不存在或不属于当前用户')
        return row

    def remove(self, principal, ident, expected_revision=None):
        with self.store.transaction():
            row = self.device(principal, ident)
            if expected_revision is not None and (type(expected_revision) is not int or row['revision'] != expected_revision):
                raise Conflict('设备订阅已变化，请刷新后核对')
            self._deactivate(row, 'removed')
            return self.public(self.device(principal, ident))

    def _deactivate(self, row, status):
        db = self.store.repositories
        changed = db.webpush.deactivate(status, self.clock(), row['id'], row['revision'])
        if changed:
            db.webpush.cancel_deliveries(self.clock(), row['id'], row['revision'])

    def delivery_counts(self, ident):
        return dict(Counter(row[0] for row in self.store.repositories.webpush.statuses(ident)))

    def _transmit(self, device, ident, target, expires_at):
        subscription = validate_subscription(json.loads(device['subscription']))
        if subscription['expirationTime'] is not None and subscription['expirationTime'] / 1000 <= self.clock():
            with self.store.transaction(): self._deactivate(device, 'expired')
            return 'failed', '设备订阅已过期'
        key = self.store.repositories.webpush.private_key()
        ttl = max(0, min(86400, math.floor(expires_at - self.clock())))
        if ttl <= 0:
            return 'failed', '提醒已过期'
        url = product_link(target, device['origin'])
        if not url and validate_origin(device['origin']).startswith('http:'):
            url = device['origin'] + '/huohuo/open#' + urlencode({k:v for k,v in target.items() if v})
        if not url:
            return 'failed', '提醒回访地址无效'
        payload = {'id': ident, 'title': '火火 · 测试提醒' if ident.startswith('NTT_') else '火火 · 新提醒',
                   'body': '这是一条浏览器推送测试。' if ident.startswith('NTT_') else '你关注的事项有新提醒，点击查看详情。',
                   'url': url, 'expires_at': expires_at}
        try:
            code = self.sender(subscription, payload, key[0], ttl)
            if type(code) is int and 200 <= code < 300:
                return 'accepted', '推送服务已受理，设备显示和阅读状态未知'
            if code in (404, 410):
                with self.store.transaction(): self._deactivate(device, 'expired')
                return 'failed', '设备订阅已失效，请重新启用'
            if code == 429:
                return 'retry', '推送服务限流'
            if type(code) is int and 300 <= code < 500:
                return 'failed', '推送服务拒绝请求'
            return 'unknown', '推送服务结果未知，禁止自动重发'
        except DeliveryError as exc:
            return ('unknown' if exc.outcome_uncertain else 'retry' if exc.retryable else 'failed'), exc.code
        except Exception:
            return 'unknown', '推送结果未知，禁止自动重发'

    def deliver(self, permit):
        ident = permit['decision_id']
        with self.store.transaction():
            db = self.store.repositories
            # A fixed target set: later subscriptions never receive old queued history.
            if permit['attempts'] == 1:
                db.webpush.queue(ident, self.clock(), permit['principal'], permit['created_at'])
            targets = list(db.webpush.pending(ident))
        for target in targets:
            with self.store.transaction():
                # Reuse every business gate, including between slow device requests.
                current = self.owner.reserve(ident, 'webpush', recheck_permit=permit['permit_id'])
                if not current:
                    break
                device = self.device(permit['principal'], target['subscription_id'])
                if device['status'] != 'active' or device['revision'] != target['revision']:
                    db.webpush.cancel(self.clock(), ident, device['id'])
                    continue
                token = uuid.uuid4().hex
                claimed = db.webpush.reserve(token, self.clock(), ident, device['id'])
                if not claimed:
                    continue
            status, detail = self._transmit(device, ident, current['webpush_target'], permit['expires_at'])
            if status == 'retry' and target['attempts'] + 1 >= 3:
                status = 'failed'
            with self.store.transaction():
                db.webpush.settle(status, detail, self.clock(), ident, device['id'], token)
        counts = self.delivery_counts(ident)
        status = 'retry' if counts.get('retry') else 'unknown' if counts.get('unknown') or counts.get('in_flight') else 'accepted' if counts.get('accepted') else 'failed'
        labels = {'accepted': '已提交', 'unknown': '结果未知', 'in_flight': '结果待核对', 'retry': '等待重试', 'failed': '失败', 'cancelled': '取消', 'queued': '尚未发送'}
        detail = '；'.join(f'{labels.get(key,key)} {value} 台' for key, value in counts.items()) or '没有符合本次提醒时间的订阅设备'
        return status, detail + '。提交不代表设备显示或已读'

    def prepare_test(self, principal, test_id, subscription_id):
        device = self.device(principal, subscription_id)
        if device['status'] != 'active':
            raise Invalid('设备订阅未启用')
        self.store.repositories.webpush.save_target(test_id, device['id'], device['revision'])
        return device['label']

    def test_device(self, principal, test_id):
        target = self.store.repositories.webpush.target(test_id)
        if not target:
            raise Invalid('缺少测试设备')
        device = self.device(principal, target['subscription_id'])
        if device['status'] != 'active' or device['revision'] != target['revision']:
            raise Conflict('设备订阅已变化，请重新准备测试')
        return device

    def send_test(self, principal, row):
        device = self.test_device(principal, row['test_id'])
        status, detail = self._transmit(device, row['test_id'], {'huohuo-view': 'notifications'}, row['expires_at'])
        return ('failed' if status == 'retry' else status), detail

    def recover(self):
        # Crash recovery is deliberately conservative: pause the unfinished target set.
        self.store.repositories.webpush.recover(self.clock(), self.clock() - 60)
