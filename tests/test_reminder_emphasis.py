"""Real decisions and delivered app receipts, using only the isolated test ledger."""
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

import test_position_risk_inheritance as positions
import test_price_execution as prices
import test_t_trade as trades
from test_agreed_execution import CheckFixture
from test_source_agreements import RIGHTS
from huohuo.market.contracts import UNITS, envelope
from huohuo.market.service import MarketData
from huohuo.research_partner.model_admission import run_program
from huohuo.research_partner.contact import ContactDecisionService


def decision_clock(case):
    # Match the fixture's trading session, even on weekends.
    case.enterContext(patch('huohuo.mandates.ContactDecisionService',
        lambda store: ContactDecisionService(store, now=lambda: datetime.fromtimestamp(case.t, timezone.utc))))


class AppProjectionTests(CheckFixture):
    def test_approved_quote_to_http_card_and_loss_of_source_rights(self):
        self.update(self.a, scope={'rights': {**RIGHTS, 'local': 'allow'}})
        investor = positions.PositionRiskInheritanceTest()
        investor.inv = self.core.investment
        investor.holding(100)
        investor.commit({'command': 'position_risk', 'payload': {
            'operation': 'override', 'ticker': '600519', 'config': investor.config()}})
        mid = self.core.position_risk.view('owner')['plans'][0]['targets']['stop_loss']['mandate_id']
        self.bind(mid, self.a)
        self.discover(92)
        job = self.claim()
        status, result = self.call('/worker/attempts/' + job['attempt_id'] + '/program-run', {},
                                   'worker-secret', {'X-Attempt-Token': job['lease_token']})
        self.assertEqual(status, 200, result)
        self.assertEqual(result['status'], 'succeeded')
        self.core.tick()
        status, feed = self.call('/notifications/in-app')
        self.assertEqual(status, 200)
        self.assertEqual(len(feed['items']), 1)
        row = feed['items'][0]
        self.assertEqual(row['mandate_id'], mid)
        self.assertIn('合成公司', row['title'])
        self.assertIn('600519', row['title'])
        self.assertEqual(row['emphasis']['value'], 92)
        self.assertEqual(row['emphasis']['line'], 94)
        self.assertTrue(row['emphasis']['focus'])
        self.assertTrue(row['persistent'])
        self.update(self.a, enabled=False)
        stale = self.call('/notifications/in-app')[1]
        self.assertNotIn('emphasis', str(stale))
        self.assertNotIn('92.00', str(stale))


class PositionEmphasisTests(unittest.TestCase):
    setUp = positions.PositionRiskInheritanceTest.setUp
    tearDown = positions.PositionRiskInheritanceTest.tearDown
    commit = positions.PositionRiskInheritanceTest.commit
    holding = positions.PositionRiskInheritanceTest.holding
    config = positions.PositionRiskInheritanceTest.config

    def deliver(self, price, single=True):
        self.t = datetime(2026, 10, 28, 3, tzinfo=timezone.utc).timestamp()
        self.repo.clock = lambda: self.t
        decision_clock(self)
        stamp = lambda: datetime.fromtimestamp(self.t, timezone.utc).isoformat()

        def provider(request):
            return envelope('fixture:position', {'items': [
                {'code': code, 'name': '合成公司', 'price': price, 'previous_close': 10,
                 'pct_change': (price - 10) * 10, 'volume_ratio': 1, 'turnover': 2,
                 'amount_yi': 3, 'volume': 1000, 'units': dict(UNITS), 'as_of': stamp(),
                 'time_known': True} for code in request['codes']]}, as_of=stamp())

        calendar = SimpleNamespace(is_trading_day=lambda day: True)
        self.core.service.calendar = calendar
        server = SimpleNamespace(repo=self.repo, mandates=self.core, calendar=calendar,
                                 market=MarketData(provider, clock=self.repo.clock, now=stamp),
                                 config={'principal': 'owner'})
        self.core.notifications.save('owner', {'expected_revision': 0, 'enabled': True,
            'timezone': 'Asia/Shanghai', 'quiet_hours': None, 'channels': ['app']})
        payload = {'operation': 'global', 'config': self.config()}
        if single:
            payload.update(operation='override', ticker='600519')
        self.commit({'command': 'position_risk', 'payload': payload})
        self.core.tick()
        while job := self.repo.claim('app-test'):
            self.assertEqual(run_program(server, job['attempt_id'], job['lease_token'])['status'], 'succeeded')
        self.core.tick()
        return self.card()

    def card(self):
        rows = self.core.notifications.in_app('owner')['items']
        self.assertEqual(len(rows), 1)
        return rows[0]

    def test_only_a_confirmed_breached_position_line_can_focus(self):
        row = self.deliver(9)
        self.assertIn('跌破止损线', row['title'])
        cue = row['emphasis']
        self.assertEqual(cue['level'], 'risk')
        self.assertIs(cue['focus'], True)
        self.assertEqual(cue['reason'], 'stop_loss')
        self.assertEqual(cue['line'], 9.4)
        self.assertEqual(cue['value'], 9)
        self.assertLessEqual(cue['expires_at'], self.t + 180)
        self.assertEqual(self.card(), row)
        self.assertEqual(self.core.notifications.in_app('other')['items'], [])
        self.t += 181
        self.assertNotIn('emphasis', self.card())

    def test_touch_without_breach_is_local_and_rearm_invalidates_old_event(self):
        row = self.deliver(9.4)
        self.assertIn('触及止损线', row['title'])
        self.assertEqual(row['emphasis']['level'], 'risk')
        self.assertIs(row['emphasis']['focus'], False)
        self.commit({'command': 'position_risk', 'payload': {
            'operation': 'rearm', 'ticker': '600519', 'kind': 'stop_loss'}})
        for item in self.core.notifications.in_app('owner')['items']:
            self.assertNotIn('emphasis', item)

    def test_global_stop_is_local(self):
        cue = self.deliver(9, single=False)['emphasis']
        self.assertEqual(cue['level'], 'risk')
        self.assertIs(cue['focus'], False)

    def test_protecting_a_gain_or_a_changed_cost_never_takes_the_screen(self):
        row = self.deliver(9)
        self.assertIs(row['emphasis']['focus'], True)
        self.holding(8)
        self.assertIs(self.card()['emphasis']['focus'], False)
        self.holding(11)
        self.assertIs(self.card()['emphasis']['focus'], False)

    def test_take_profit_does_not_suggest_a_buy_or_a_loss(self):
        cue = self.deliver(12)['emphasis']
        self.assertEqual(cue['level'], 'clue')
        self.assertFalse(cue['focus'])


class OpportunityTests(unittest.TestCase):
    def setUp(self):
        trades.TTradeTests.setUp(self)
        self.raw_query = self.market.query
        self.market.query = lambda request: {**self.raw_query(request), 'source': 'fixture:watch'}

    tearDown = trades.TTradeTests.tearDown
    create = trades.TTradeTests.create
    accept = trades.TTradeTests.accept
    claim_for = trades.TTradeTests.claim_for
    run_for = trades.TTradeTests.run_for
    arm = trades.TTradeTests.arm
    watch_for = trades.TTradeTests.watch_for

    def test_missing_quote_source_keeps_original_message_without_priority(self):
        self.market.query = self.raw_query
        decision_clock(self)
        self.arm()
        row = self.core.notifications.in_app('alice')['items'][0]
        self.assertNotIn('emphasis', row)
        self.assertIn('提醒价', row['body'])

    def test_structured_watch_distinguishes_low_buy_from_stop_loss(self):
        decision_clock(self)
        mid = self.create()['mandate']['mandate_id']
        self.accept(95)
        self.run_for(mid, 95)
        row = self.core.notifications.in_app('alice')['items'][0]
        self.assertEqual(row['emphasis']['level'], 'opportunity')
        self.assertEqual(row['emphasis']['reason'], 'low_buy')
        self.assertFalse(row['emphasis']['focus'])

    def test_surge_within_the_watch_window_is_a_separate_opportunity(self):
        decision_clock(self)
        _, watch = self.arm()
        mid = watch['mandate_id']
        self.run_for(mid, 95)
        self.accept(101)
        self.run_for(mid, 101)
        row = next(r for r in self.core.notifications.in_app('alice')['items'] if r['mandate_id'] == mid)
        cue = row['emphasis']
        self.assertEqual((cue['level'], cue['reason'], cue['focus']), ('opportunity', 't_watch', False))
        self.assertAlmostEqual(cue['line'], 97.85)
        self.assertLessEqual(cue['expires_at'], datetime.fromisoformat(watch['window_end']).timestamp())


class PriceClueTests(unittest.TestCase):
    setUp = prices.PriceExecutionTests.setUp
    tearDown = prices.PriceExecutionTests.tearDown
    create = prices.PriceExecutionTests.create
    server = prices.PriceExecutionTests.server
    execute = prices.PriceExecutionTests.execute

    def test_plain_falling_price_is_only_a_clue(self):
        self.market.price = 90
        self.create('<=', 100)
        self.execute()
        row = self.core.notifications.in_app('alice')['items'][0]
        self.assertEqual(row['emphasis']['level'], 'clue')
        self.assertFalse(row['emphasis']['focus'])
        self.core.notifications.acknowledge_app('alice', row['id'])
        self.assertFalse(self.core.notifications.in_app('alice')['items'])
