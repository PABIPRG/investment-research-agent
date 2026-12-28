"""盘中监控使用合成时钟和交易日历。执行、归属和查询走真实本地业务库。"""
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from huohuo.contracts import Invalid
from huohuo.execution import Conflict, Repository
from huohuo.mandates import Mandates
from huohuo.mandate_history import history_page
from huohuo.market.contracts import UNITS
from huohuo.research import snapshot
from huohuo.research_partner.market_sources import collect_market
from huohuo.research_partner.model_admission import admit, run_program
from huohuo.research_partner.price_execution import run as run_price

SCOPE = {'entity_id': 'SEC:CN:A:600519', 'exchange': 'SSE', 'operation': 'market_quote'}


class IntradayTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / 'business.db'
        self.at('19:27')
        self.trading = True
        self.open()
        self.addCleanup(lambda: self.core.store.close())
        self.core.entities.directory = lambda: {'status': 'ok', 'rows': [{'code': '600519', 'name': '贵州茅台'}],
                                                'source': {'provider': 'fixture'}}
        r = self.core.entities.resolve('alice', 'chat', '600519股票行情')
        confirmed = self.core.entities.confirm('alice', 'chat', r['snapshot_id'], r['version'],
                                               {r['mentions'][0]['mention_id']: SCOPE['entity_id']}, 'answer')
        self.cid = confirmed['confirmations'][0]['confirmation_id']

    def at(self, time, day='2025-12-18'):
        self.now = datetime.fromisoformat(day + 'T' + time).replace(tzinfo=ZoneInfo('Asia/Shanghai')).timestamp()

    def open(self):
        self.repo = Repository(self.path, clock=lambda: self.now)
        self.core = Mandates(self.repo, 'synthetic')
        self.core.service.calendar = SimpleNamespace(is_trading_day=lambda day: self.trading)

    def create(self, op='market_quote', key='plan-intraday', **extra):
        item = self.core.create('alice', dict(session_id='chat', confirmation_id=self.cid, request_key=key,
                                goal='合成委托跟进', scope=dict(SCOPE, operation=op), contact_note='仅在应用内', **extra))
        return item['mandate']['mandate_id']

    def view(self, mid):
        return self.core.get('alice', mid, summary=True)

    def command(self, mid, action):
        v = self.view(mid)
        return self.core.command('alice', mid, action, dict(request_key='command-'+mid+action+str(v['generation']),
                                 expected_revision=v['mandate']['current_revision'], expected_generation=v['generation']))

    def price_mandate(self):
        return self.create(contact_rule={'mode': 'condition', 'condition': {
            'type': 'numeric', 'metric': 'price', 'operator': '>=', 'threshold': 105}})

    def server(self):
        return SimpleNamespace(repo=self.repo, mandates=self.core, config={'principal': 'alice'},
                               calendar=self.core.service.calendar)

    def quote(self, seconds=0, price=102):
        stamp = datetime.fromtimestamp(self.now - seconds, timezone.utc).isoformat()
        row = dict(code='600519', name='合成测试', price=price, time_known=True, as_of=stamp, units=dict(UNITS))
        fixture = SimpleNamespace(query=lambda _: dict(source='合成行情', status='ok', stale=False,
                                  complete=True, as_of=stamp, warnings=[], data={'items': [row]}))
        return collect_market(SCOPE, fixture)

    def no_scan(self):
        calls = []
        self.assertFalse(self.core.sources.discover(lambda sc: calls.append(sc))['checked'])
        self.assertFalse(calls)
        self.core.tick()
        self.assertIsNone(self.repo.claim('idle'))

    def test_summary_keeps_agreed_interval_when_closed_and_paused(self):
        for op, seconds in [('market_quote', 60), ('quote_snapshot', 900)]:
            mid = self.create(op=op, key='cadence-' + op)
            self.assertEqual(self.view(mid)['monitoring']['interval_seconds'], seconds)
            self.command(mid, 'pause')
            summary = self.view(mid)['monitoring']
            self.assertEqual(summary['interval_seconds'], seconds)
            self.assertNotIn('state', summary)

    def test_night_lunch_weekend_and_holiday_then_one_opening_check_after_restart(self):
        mid = self.create()
        for time, day, market_day in [('19:27', '2025-12-18', True), ('10:00', '2025-12-19', False),
                                      ('10:00', '2025-12-20', True), ('09:29:59', '2025-12-22', True)]:
            self.at(time, day)
            self.trading = market_day
            self.no_scan()
            self.assertEqual(self.view(mid)['monitoring']['state'], 'waiting_open')
            self.assertEqual(self.view(mid)['counts']['research'], 0)
        self.core.store.close()
        self.open()
        self.at('09:30', '2025-12-22')
        self.core.tick()
        self.core.tick()
        self.assertIsNotNone(self.repo.claim('worker'))
        self.assertIsNone(self.repo.claim('same'))
        self.assertEqual(self.view(mid)['counts']['research'], 1)

    def test_snapshot_first_run_pauses_at_lunch_and_queued_work_respects_close(self):
        mid = self.create('quote_snapshot')
        self.at('11:30')
        self.no_scan()
        self.assertEqual(self.view(mid)['monitoring']['state'], 'waiting_open')
        self.at('13:00')
        self.core.tick()
        self.assertEqual(self.view(mid)['counts']['research'], 1)
        self.at('15:00')
        self.no_scan()
        self.assertEqual(self.view(mid)['monitoring']['state'], 'waiting_open')
        once = self.repo.create('alice', 'manual', SCOPE, '独立查询')
        self.assertEqual(self.repo.claim('manual')['execution_id'], once['execution_id'])
        self.at('09:30', '2025-12-19')
        self.assertIsNotNone(self.repo.claim('resumed'))

    def test_missing_calendar_does_not_fail_or_scan_and_recovers_without_a_retry_click(self):
        mid = self.create()
        self.at('10:00')
        for value in (None, SimpleNamespace(is_trading_day=lambda _: None),
                      SimpleNamespace(is_trading_day=lambda _: 1 / 0)):
            self.core.service.calendar = value
            self.no_scan()
            self.assertEqual(self.view(mid)['monitoring']['state'], 'calendar_unavailable')
            self.assertIsNone(self.view(mid)['source_check'])
        self.core.service.calendar = SimpleNamespace(is_trading_day=lambda _: True)
        self.core.tick()
        self.assertIsNotNone(self.repo.claim('worker'))

    def test_paused_plans_do_not_restart_at_open_or_after_resume_at_night(self):
        mid = self.create()
        self.core.tick()
        self.command(mid, 'pause')
        self.at('09:30', '2025-12-19')
        self.no_scan()
        self.assertNotIn('state', self.view(mid)['monitoring'])
        self.at('20:00', '2025-12-19')
        self.command(mid, 'resume')
        self.no_scan()
        self.at('10:00', '2025-12-22')
        self.core.tick()
        self.assertIsNotNone(self.repo.claim('worker'))
        self.assertIsNone(self.repo.claim('other'))

    def test_stale_or_missing_quote_does_not_become_a_new_event(self):
        mid = self.create()
        self.at('09:30')
        for doc in [self.quote(181), {'scope': SCOPE, 'status': 'unavailable', 'reason': '没有有效报价'}]:
            self.assertTrue(self.core.sources.discover(lambda sc: doc)['checked'])
            self.assertEqual(self.view(mid)['monitoring']['state'], 'awaiting_quote')
            self.core.tick()
            self.assertIsNone(self.repo.claim('wait-for-valid-quote'))
            self.assertEqual(self.view(mid)['counts']['research'], 0)
            self.assertFalse(self.core.get('alice', mid)['sources'])
            self.assertFalse(self.view(mid)['decisions'])
            self.now += 60
        self.assertEqual(self.core.sources.discover(lambda sc: self.quote())['status'], 'ok')
        self.assertEqual(self.view(mid)['monitoring']['state'], 'open')
        self.assertEqual(len(self.core.get('alice', mid)['sources']), 1)
        self.core.tick()
        self.assertIsNotNone(self.repo.claim('recovered'))
        self.now += 59
        self.assertFalse(self.core.sources.discover()['checked'])
        self.at('11:30')
        self.assertFalse(self.core.sources.discover(lambda sc: self.quote())['checked'])
        self.assertEqual(self.view(mid)['monitoring']['state'], 'waiting_open')
        self.at('13:00')
        self.assertTrue(self.core.sources.discover(lambda sc: self.quote())['checked'])

    def test_queued_monitor_waits_while_collecting_and_after_failure_without_blocking_manual_jobs(self):
        mid = self.create()
        self.at('10:00')
        self.core.tick()
        queued = self.view(mid)['executions'][0]['execution_id']
        manual = self.repo.create('alice', 'manual-same-scope', SCOPE, '主动研究')
        received = []

        def failed(sc):
            received.append(self.repo.claim('parallel-worker')['execution_id'])
            return {'scope': sc, 'status': 'unavailable', 'reason': 'market_source_unavailable'}

        self.core.sources.discover(failed)
        self.assertEqual(received, [manual['execution_id']])
        self.assertIsNone(self.repo.claim('after-failure'))
        self.assertEqual(self.repo.get('alice', queued)['status'], 'queued')
        self.now += 60
        self.core.sources.discover(lambda sc: self.quote())
        self.assertEqual(self.repo.claim('resumed')['execution_id'], queued)

    def test_claimed_just_before_break_releases_lease_without_fetching_or_failing(self):
        self.at('11:29:59')
        mid = self.price_mandate()
        self.core.tick()
        job = self.repo.claim('before-break')
        self.at('11:30')
        calls = []
        outcome = run_price(self.server(), job['attempt_id'], job['lease_token'], lambda sc: calls.append(sc))
        self.assertEqual(calls, [])
        self.assertEqual(outcome['status'], 'queued')
        self.assertIsNone(self.repo.claim('during-break'))
        self.assertFalse(self.view(mid)['decisions'])
        with self.assertRaises(Conflict):
            self.repo.heartbeat(job['attempt_id'], job['lease_token'])
        self.at('13:00')
        resumed = self.repo.claim('after-break')
        self.assertEqual(job['execution_id'], resumed['execution_id'])
        self.assertNotEqual(job['attempt_id'], resumed['attempt_id'])
        run_program(self.server(), resumed['attempt_id'], resumed['lease_token'], lambda _: self.quote())
        self.core.tick()
        self.assertEqual(self.view(mid)['counts']['research'], 1)
        self.assertEqual(self.view(mid)['decisions'][0]['condition_result'], 'unmet')

    def test_model_prepared_before_break_cannot_submit_during_break(self):
        self.at('11:29:59')
        self.create('quote_snapshot')
        self.core.tick()
        job = self.repo.claim('worker')
        self.assertEqual(admit(self.server(), job['attempt_id'], job['lease_token'], 'prepare')['mode'], 'model')
        self.at('11:30')
        result = admit(self.server(), job['attempt_id'], job['lease_token'], 'submit')
        self.assertEqual((result['mode'], result['reason']), ('blocked', 'intraday_deferred'))
        self.at('13:00')
        resumed = self.repo.claim('worker')
        self.assertEqual(job['execution_id'], resumed['execution_id'])
        self.assertEqual(admit(self.server(), resumed['attempt_id'], resumed['lease_token'], 'submit')['mode'], 'model')
        # 已保留提交资格的执行不能再次排队产生额外模型调用。
        self.at('15:00')
        self.assertIsNone(self.repo.claim('another'))
        self.assertEqual(self.repo.get('alice', job['execution_id'])['status'], 'running')

    def finish_initial_price(self):
        self.at('11:26')
        mid = self.price_mandate()
        self.core.tick()
        first = self.repo.claim('initial')
        run_program(self.server(), first['attempt_id'], first['lease_token'], lambda _: self.quote())
        self.core.tick()
        return mid

    def queue_at_lunch(self):
        mid = self.finish_initial_price()
        self.at('11:29:59')
        self.core.sources.discover(lambda _: self.quote(price=106))
        self.core.tick()
        queued = self.view(mid)['executions'][0]['execution_id']
        self.assertEqual(self.repo.get('alice', queued)['status'], 'queued')
        self.at('11:30')
        self.no_scan()
        self.at('13:00')
        self.assertIsNone(self.repo.claim('before-new-observation'))
        return mid, queued

    def test_same_price_after_lunch_uses_fresh_quote_once_without_rewriting_morning_evidence(self):
        mid, queued = self.queue_at_lunch()
        before = self.core.get('alice', mid)['sources']
        self.core.sources.discover(lambda _: self.quote(price=106))
        self.core.tick()
        job = self.repo.claim('after-lunch')
        self.assertEqual(job['execution_id'], queued)
        self.assertEqual(self.core.get('alice', mid)['sources'], before)
        self.assertEqual(self.core.bound_source(queued)['data_as_of'], self.quote(price=106)['data_as_of'])
        run_program(self.server(), job['attempt_id'], job['lease_token'])
        self.core.tick()
        self.assertIsNone(self.repo.claim('duplicate'))
        self.assertEqual(self.repo.get('alice', queued)['status'], 'succeeded')
        self.assertEqual([d['condition_result'] for d in self.core.get('alice', mid)['decisions']].count('met'), 1)
        self.now += 60
        self.core.sources.discover(lambda _: self.quote(price=106))
        self.core.tick()
        self.assertIsNone(self.repo.claim('duplicate-again'))

    def test_new_price_after_lunch_does_not_use_old_event_or_drop_history(self):
        mid, queued = self.queue_at_lunch()
        self.core.sources.discover(lambda _: self.quote(price=101))
        self.core.tick()
        job = self.repo.claim('after-lunch')
        self.assertNotEqual(job['execution_id'], queued)
        run_program(self.server(), job['attempt_id'], job['lease_token'])
        self.core.tick()
        self.assertIsNone(self.repo.claim('superseded'))
        self.assertEqual(self.repo.get('alice', queued)['status'], 'cancelled')
        self.assertEqual(self.view(mid)['counts']['research'], 3)
        self.assertEqual([d['condition_result'] for d in self.core.get('alice', mid)['decisions']], ['unmet', 'unmet'])

    def test_same_price_after_restart_before_event_was_routed(self):
        mid = self.finish_initial_price()
        self.at('11:29:59')
        self.core.sources.discover(lambda _: self.quote(price=106))
        self.core.store.close()  # 事件刚写入，尚未创建复核任务。
        self.at('13:00')
        self.open()
        self.core.sources.discover(lambda _: self.quote(price=106))
        self.core.tick()
        job = self.repo.claim('after-restart')
        self.assertEqual(self.core.bound_source(job['execution_id'])['data_as_of'], self.quote(price=106)['data_as_of'])
        run_program(self.server(), job['attempt_id'], job['lease_token'])
        self.core.tick()
        self.assertIsNone(self.repo.claim('duplicate'))
        self.assertEqual(self.view(mid)['counts']['research'], 2)

    def test_waiting_same_price_is_updated_before_previous_quote_ages_out(self):
        self.finish_initial_price()
        self.at('11:27')
        self.core.sources.discover(lambda _: self.quote(seconds=120, price=106))
        self.core.tick()
        self.now += 60
        new_quote = self.quote(price=106)
        self.core.sources.discover(lambda _: new_quote)
        self.now += 1
        job = self.repo.claim('under-lease')
        self.assertEqual(self.core.bound_source(job['execution_id'])['data_as_of'], new_quote['data_as_of'])
        self.assertEqual(admit(self.server(), job['attempt_id'], job['lease_token'], 'prepare')['mode'], 'program')

    def test_fallback_provider_never_replaces_evidence_on_the_old_event(self):
        self.at('11:00')
        scope = dict(SCOPE, operation='quote_snapshot')

        def data(sina=False):
            fields = ['合成证券', '100', '99', '101'] + ['0'] * 26 + ['2025-12-18', '13:00:00']
            raw = ({'provider': 'sina', 'symbol': 'sh600519', 'line': 'var hq_str_sh600519="' + ','.join(fields) + '";'}
                   if sina else {'data': {'diff': [{'f12': '600519', 'f2': 106, 'f18': 99, 'f124': int(self.now)}]}})
            doc = snapshot(scope, lambda _: (raw, 'https://example.invalid/quote'))
            return dict(doc, observed_at=datetime.fromtimestamp(self.now, timezone.utc).isoformat())

        self.create('quote_snapshot', contact_rule={'mode': 'condition', 'condition': {
            'type': 'numeric', 'metric': 'price', 'operator': '>=', 'threshold': 105}})
        self.core.tick()
        first = self.repo.claim('initial')
        run_program(self.server(), first['attempt_id'], first['lease_token'], lambda _: data())
        self.core.tick()
        self.at('11:29')
        self.assertEqual(self.core.sources.discover(lambda _: data())['status'], 'ok')
        self.core.tick()
        old = self.core.store._connect().execute("SELECT id FROM executions WHERE status='queued'").fetchone()[0]
        self.at('13:00')
        self.assertEqual(self.core.sources.discover(lambda _: data(True))['status'], 'ok')
        self.core.tick()
        next_job = self.repo.claim('afternoon')
        self.assertEqual(self.core.bound_source(next_job['execution_id'])['source'], 'sina')
        self.assertEqual(self.core.bound_source(old)['source'], 'eastmoney')
        self.assertEqual(self.repo.get('alice', old)['status'], 'cancelled')
        self.assertIsNone(self.repo.claim('no-duplicate'))

    def test_once_filter_precedes_paging_and_does_not_change_ownership_or_history(self):
        mid = self.create()
        standalone = []
        for i in range(53):
            self.now += 1
            run = self.repo.create('alice', 'manual-'+str(i), SCOPE, '单次研究')
            standalone.append(run['execution_id'])
        self.at('10:00', '2025-12-19')
        self.core.tick()
        bound = self.view(mid)['executions'][0]['execution_id']
        self.assertEqual(self.repo.recent('alice')['executions'][0]['execution_id'], bound)
        first = self.repo.recent('alice', category='once', status='queued')
        self.assertEqual(len(first['executions']), 50)
        last = self.repo.recent('alice', category='once', status='queued', before=first['next_cursor'])
        self.assertFalse(last['has_more'])
        self.assertEqual([r['execution_id'] for r in first['executions'] + last['executions']], standalone[::-1])
        self.assertEqual(self.repo.recent('bob', category='once')['executions'], [])
        with self.assertRaises(Invalid):
            self.repo.recent('alice', category='once', before=bound)
        with self.assertRaises(Invalid):
            self.repo.recent('alice', category='bad')
        self.assertEqual(history_page(self.core, 'alice', mid, 'research')['executions'][0]['execution_id'], bound)
        self.assertEqual(self.repo.get('alice', bound)['execution_id'], bound)
        self.assertEqual(self.view(mid)['counts']['research'], 1)
