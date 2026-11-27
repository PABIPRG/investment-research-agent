"""低吸提醒后的做T观察；合成行情，不发真实通知、不下单。"""
import json
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from tempfile import TemporaryDirectory
from unittest import mock
from zoneinfo import ZoneInfo

from huohuo.contracts import Invalid
from huohuo.execution import Repository
from huohuo.market.contracts import UNITS
from huohuo.mandates import Mandates
from huohuo.research_partner.market_sources import collect_market

ZONE = ZoneInfo('Asia/Shanghai')
SCOPE = {'entity_id': 'SEC:CN:A:600519', 'exchange': 'SSE', 'operation': 'market_quote'}


class Quote:
    price = 95

    def __init__(self, stamp):
        self.stamp = stamp

    def query(self, request):
        row = {
            'code': '600519', 'name': '贵州茅台', 'price': self.price,
            'time_known': True, 'as_of': self.stamp(),
            'units': dict(UNITS),
        }
        return {
            'status': 'ok', 'stale': False, 'complete': True,
            'as_of': row['as_of'], 'warnings': [], 'data': {'items': [row]},
        }


class TTradeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.path = Path(self.tmp.name) / 'business.db'
        self.t = datetime(2026, 11, 4, 10, 0, tzinfo=ZONE).timestamp()
        self.repo = Repository(self.path)
        self.repo.clock = lambda: self.t
        self.core = Mandates(self.repo, 'fixture')
        self.core.service.calendar = SimpleNamespace(is_trading_day=lambda day: day.weekday() < 5)
        self.market = Quote(lambda: datetime.fromtimestamp(self.t, timezone.utc).isoformat())
        self.core.market = self.market
        self.core.entities.directory = lambda: {
            'status': 'ok',
            'rows': [{'code': '600519', 'name': '贵州茅台'}],
            'source': {'provider': 'fixture'},
        }
        resolved = self.core.entities.resolve('alice', 'test', '600519行情')
        confirmed = self.core.entities.confirm(
            'alice', 'test', resolved['snapshot_id'], resolved['version'],
            {resolved['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'fixture',
        )
        self.cid = confirmed['confirmations'][0]['confirmation_id']
        self.core.notifications.save('alice', {
            'expected_revision': 0, 'enabled': True, 'channels': ['app'],
            'timezone': 'Asia/Shanghai', 'quiet_hours': None,
        })

    def tearDown(self):
        self.core.store.close()
        self.tmp.cleanup()

    def create(self, key='t-trade-create', surge=3.0, quantity=None):
        body = {
            'request_key': key,
            'session_id': 'test',
            'confirmation_id': self.cid,
            'ticker': '600519',
            'buy_below': 100,
            'surge_percent': surge,
        }
        if quantity is not None:
            body['quantity'] = quantity
        return self.core.t_trade.create('alice', body)

    def accept(self, price):
        self.market.price = price
        self.core.sources.accept('alice', collect_market(SCOPE, self.market))

    def claim_for(self, mandate_id):
        row = self.core.store._connect().execute(
            'SELECT x.execution_id FROM execution_jobs x JOIN executions e ON e.id=x.execution_id '
            'JOIN research_jobs j ON j.job_id=x.job_id JOIN source_versions s ON s.event_id=j.trigger_event_id '
            "WHERE x.mandate_id=? AND e.status='queued' ORDER BY s.observed_at DESC, e.created_at DESC LIMIT 1",
            (mandate_id,),
        ).fetchone()
        return self.repo.claim('fixture', execution_id=row[0]) if row else None

    def run_for(self, mandate_id, price):
        from huohuo.research_partner.price_execution import run
        self.core.tick()
        job = self.claim_for(mandate_id)
        self.assertIsNotNone(job, '预期有可执行的程序价格任务')
        self.market.price = price
        document = collect_market(SCOPE, self.market)
        server = SimpleNamespace(
            repo=self.repo, mandates=self.core, market=self.market,
            calendar=self.core.service.calendar, config={'principal': 'alice'},
        )
        result = run(server, job['attempt_id'], job['lease_token'], loader=lambda _: document)
        self.assertEqual(result['status'], 'succeeded')
        self.core.tick()
        return job

    def set_holding(self, quantity):
        document = {
            'default': [{'ticker': '600519', 'name': '贵州茅台', 'quantity': quantity}],
            'watchlist': [], 'manual_trades': [], 'snapshots': [],
            'trade_revisions': [], 'corrections': [],
            'holdings_recorded': True, 'watchlist_recorded': False,
        }
        self.core.store._connect().execute(
            "INSERT INTO investment_facts(principal,version,document,updated_at) VALUES('alice',1,?,'2026-11-04T00:00:00+00:00')",
            (json.dumps(document),),
        )

    def watch_for(self, source_mid):
        view = self.core.get('alice', source_mid)
        self.assertIn('t_trade', view)
        self.assertEqual(view['t_trade']['kind'], 'low_buy')
        watches = view['t_trade']['watches']
        active = [w for w in watches if w['status'] in ('armed', 'triggered')]
        return (active or watches)[0]

    def arm(self):
        source = self.create()
        source_mid = source['mandate']['mandate_id']
        self.accept(95)
        self.run_for(source_mid, 95)
        watch = self.watch_for(source_mid)
        self.assertEqual(watch['status'], 'armed')
        return source_mid, watch

    def test_low_buy_arms_window_and_surge_notifies_once_with_t_plus_one(self):
        source_mid, watch = self.arm()
        self.assertAlmostEqual(watch['reference_price'], 95)
        self.assertAlmostEqual(watch['target_price'], 97.85)
        self.assertEqual(watch['window_basis'], 'calendar')
        self.assertEqual(watch['window_end'], datetime(2026, 11, 5, 15, 0, tzinfo=ZONE).isoformat())
        self.assertFalse(watch['same_day_eligible'])
        self.assertEqual(watch['holding_status'], 'not_recorded')
        self.assertIn('T+1', watch['holding_note'])
        self.assertEqual(len(self.core.get('alice', source_mid)['notifications']), 1)

        # 先消费低吸时回补的95元观察任务，再模拟次日快速拉升。
        self.run_for(watch['mandate_id'], 95)
        self.assertEqual(self.watch_for(source_mid)['status'], 'armed')
        self.accept(101)
        self.run_for(watch['mandate_id'], 101)

        t_view = self.core.get('alice', watch['mandate_id'])
        self.assertEqual(t_view['t_trade']['watch']['status'], 'triggered')
        self.assertEqual(len(t_view['notifications']), 1)
        message = t_view['notifications'][0]
        self.assertIn('做T观察线', message['message_title'])
        self.assertIn('3%', message['message_body'])
        self.assertIn('T+1', message['message_body'])
        self.assertIn('交易成本和税费', message['message_body'])
        self.assertEqual(t_view['t_trade']['watch']['reference_price'], 95)

        # first_entry 只给一次发送资格；后续事件到达也不重复提醒。
        self.accept(102)
        self.core.tick()
        self.assertEqual(len(self.core.get('alice', watch['mandate_id'])['notifications']), 1)

    def test_window_expiry_ends_observation_and_cancels_queued_reminder(self):
        source_mid, watch = self.arm()
        # 静默使做T决定留在队列，便于核对窗口结束后的撤销。
        self.core.notifications.save('alice', {
            'expected_revision': 1, 'enabled': True, 'channels': ['app'],
            'timezone': 'Asia/Shanghai', 'quiet_hours': {'start': '09:00', 'end': '11:00'},
        })
        self.accept(101)
        self.run_for(watch['mandate_id'], 101)
        queued = self.core.store._connect().execute(
            'SELECT status FROM notification_queue WHERE mandate_id=?', (watch['mandate_id'],),
        ).fetchone()
        self.assertIn(queued['status'], ('queued', 'deferred'))

        self.t = datetime(2026, 11, 5, 15, 1, tzinfo=ZONE).timestamp()
        self.core.tick()
        row = self.core.store._connect().execute(
            'SELECT status,detail FROM t_trade_watch WHERE watch_id=?', (watch['watch_id'],),
        ).fetchone()
        self.assertEqual(row['status'], 'expired')
        self.assertEqual(row['detail'], 'window_expired')
        self.assertEqual(self.core.get('alice', watch['mandate_id'])['mandate']['status'], 'ended')
        queued = self.core.store._connect().execute(
            'SELECT status,detail FROM notification_queue WHERE mandate_id=?', (watch['mandate_id'],),
        ).fetchone()
        self.assertEqual(queued['status'], 'cancelled')
        self.assertEqual(queued['detail'], 'window_expired')

    def test_source_revision_cancels_watch_and_disable_ends_both(self):
        source_mid, watch = self.arm()
        source = self.core.get('alice', source_mid)
        self.core.command('alice', source_mid, 'revise', {
            'request_key': 'revise-low-buy', 'expected_revision': 1,
            'expected_generation': source['generation'],
            'goal': source['revision']['goal'], 'scope': SCOPE, 'contact_note': '改价后继续提醒',
            'contact_rule': {
                'mode': 'condition',
                'condition': {'type': 'numeric', 'metric': 'price', 'operator': '<=', 'threshold': 90},
                'notify_on': 'first_entry', 'cooldown_minutes': 0,
            },
        })
        self.core.tick()
        row = self.core.store._connect().execute(
            'SELECT status,detail FROM t_trade_watch WHERE watch_id=?', (watch['watch_id'],),
        ).fetchone()
        self.assertEqual((row['status'], row['detail']), ('cancelled', 'source_revised'))
        self.assertEqual(self.core.get('alice', watch['mandate_id'])['mandate']['status'], 'ended')

        # 改约后的来源仍可再次低吸命中并建立新观察；disable 同时结束来源与观察。
        second_mid = source_mid
        self.accept(90)
        self.run_for(second_mid, 90)
        second_watch = self.watch_for(second_mid)
        result = self.core.t_trade.disable('alice', {
            'mandate_id': second_mid, 'request_key': 'disable-low-buy',
        })
        self.assertEqual(result['status'], 'ended')
        self.assertEqual(result['cancelled_watches'], 1)
        self.assertEqual(self.core.get('alice', second_mid)['mandate']['status'], 'ended')
        row = self.core.store._connect().execute(
            'SELECT status,detail FROM t_trade_watch WHERE watch_id=?', (second_watch['watch_id'],),
        ).fetchone()
        self.assertEqual((row['status'], row['detail']), ('cancelled', 'disabled_by_user'))
        self.assertEqual(self.core.get('alice', second_watch['mandate_id'])['mandate']['status'], 'ended')

    def test_recorded_base_position_allows_same_day_and_caps_suggestion(self):
        self.set_holding(800)
        source = self.create(quantity=500)
        source_mid = source['mandate']['mandate_id']
        self.accept(95)
        self.run_for(source_mid, 95)
        watch = self.watch_for(source_mid)
        self.assertEqual(watch['holding_status'], 'recorded_with_base')
        self.assertTrue(watch['same_day_eligible'])
        self.assertEqual(watch['base_quantity'], 800)
        self.assertEqual(watch['suggested_quantity'], 500)
        self.assertIn('底仓 800 股', watch['holding_note'])

        self.run_for(watch['mandate_id'], 95)
        self.accept(101)
        self.run_for(watch['mandate_id'], 101)
        body = self.core.get('alice', watch['mandate_id'])['notifications'][0]['message_body']
        self.assertIn('底仓 800 股', body)
        self.assertIn('参考数量是 500 股', body)

    def test_missing_reference_marks_failed_and_keeps_low_buy_notification(self):
        source = self.create()
        source_mid = source['mandate']['mandate_id']
        self.accept(95)
        with mock.patch.object(type(self.core.t_trade), '_reference_price', side_effect=Invalid('低吸提醒缺少可核对的到价')):
            self.run_for(source_mid, 95)
        watch = self.watch_for(source_mid)
        self.assertEqual(watch['status'], 'failed')
        self.assertIn('缺少可核对', watch['detail'])
        self.assertEqual(len(self.core.get('alice', source_mid)['notifications']), 1)

    def test_observation_failure_does_not_roll_back_low_buy_reminder(self):
        source = self.create()
        source_mid = source['mandate']['mandate_id']
        self.accept(95)
        with mock.patch.object(type(self.core.t_trade), 'observe', side_effect=RuntimeError('derived watch failed')):
            self.run_for(source_mid, 95)
        self.assertEqual(len(self.core.get('alice', source_mid)['notifications']), 1)

    def test_create_rejects_wrong_stock_duplicate_and_cancel_keeps_low_buy(self):
        with self.assertRaises(Invalid):
            self.core.t_trade.create('alice', {
                'request_key': 'wrong-stock', 'session_id': 'test',
                'confirmation_id': self.cid, 'ticker': '000001', 'buy_below': 10,
            })
        source = self.create()
        source_mid = source['mandate']['mandate_id']
        with self.assertRaises(Invalid):
            self.create(key='duplicate-low-buy')
        self.accept(95)
        self.run_for(source_mid, 95)
        watch = self.watch_for(source_mid)
        result = self.core.t_trade.cancel('alice', {
            'watch_id': watch['watch_id'], 'request_key': 'cancel-watch',
        })
        self.assertEqual(result['status'], 'cancelled')
        self.assertEqual(self.core.get('alice', source_mid)['mandate']['status'], 'tracking')
        self.assertEqual(self.core.get('alice', watch['mandate_id'])['mandate']['status'], 'ended')
