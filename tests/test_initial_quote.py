"""同一份有效报价只执行一次。用隔离业务库和受控时钟核对实际取证、判断与站内提醒。"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import unittest
from unittest.mock import patch

import test_intraday_mandates as fixtures
from huohuo.research import snapshot
from huohuo.research_partner.contact import ContactDecisionService
from huohuo.research_partner.model_admission import run_program
from huohuo.research_partner.publisher import OutboxPublisher


class InitialQuoteTests(unittest.TestCase):
    open = fixtures.IntradayTests.open
    at = fixtures.IntradayTests.at
    create = fixtures.IntradayTests.create
    quote = fixtures.IntradayTests.quote
    server = fixtures.IntradayTests.server
    command = fixtures.IntradayTests.command
    view = fixtures.IntradayTests.view

    def setUp(self):
        fixtures.IntradayTests.setUp(self)
        self.at('09:31')
        # 联系决定的时钟与测试仓库对齐，站内交付不依赖运行测试的真实日期。
        self.enterContext(patch('huohuo.mandates.ContactDecisionService',
            lambda store: ContactDecisionService(store, now=lambda: datetime.fromtimestamp(self.now, timezone.utc))))
        self.core.notifications.save('alice', {'expected_revision': 0, 'enabled': True, 'channels': ['app'],
                                                'timezone': 'Asia/Shanghai', 'quiet_hours': None})
        self.rule = {'mode': 'condition', 'notify_on': 'level', 'cooldown_minutes': 0,
                     'condition': {'type': 'numeric', 'metric': 'price', 'operator': '>=', 'threshold': 105}}

    def plan(self, key='plan-first-quote', op='market_quote'):
        return self.create(op, key, contact_rule=self.rule)

    def check(self, mid, n, sent):
        self.core.tick()
        self.assertIsNone(self.repo.claim('unexpected'))
        v = self.core.get('alice', mid)
        self.assertEqual([e['status'] for e in v['executions']], ['succeeded'] * n)
        self.assertEqual(len(v['evidence']), n)
        self.assertEqual(len(v['results']), n)
        self.assertEqual(len(v['decisions']), n)
        self.assertEqual([e['status'] for e in v['notifications']], ['delivered'] * sent)
        return v

    def scan(self, doc):
        self.assertEqual(self.core.sources.discover(lambda _: doc)['status'], 'ok')
        self.core.tick()

    def finish(self, job=None, independent=None):
        job = job or self.repo.claim('worker')
        self.assertIsNotNone(job)
        calls = []

        def load(scope):
            calls.append(scope)
            return independent
        run_program(self.server(), job['attempt_id'], job['lease_token'], load)
        self.assertEqual(len(calls), int(independent is not None), '已绑定有效行情时不应重复取数')
        self.core.tick()
        return job

    def test_first_quote_arrives_with_creation_one_check_even_with_level_and_no_cooldown(self):
        mid = self.plan()
        self.scan(self.quote(price=105))
        self.assertEqual(self.view(mid)['counts']['research'], 1)
        self.finish()
        v = self.check(mid, 1, 1)
        self.assertEqual(v['baseline']['evidence_ids'], v['results'][0]['structured_result']['evidence_ids'])
        self.assertEqual(v['results'][0]['structured_result']['price_snapshot']['price'], 105)
        self.core.store.close()
        self.open()
        self.now += 60
        self.scan(self.quote(price=105))
        self.check(mid, 1, 1)

    def test_first_quote_before_subscription_and_delayed_publication(self):
        self.core.sources.accept('alice', self.quote())
        mid = self.plan()
        with patch.object(OutboxPublisher, 'publish', return_value=0):
            self.core.tick()
            self.assertIsNone(self.repo.claim('hold-while-outbox-pending'))
        self.core.tick()
        self.finish()
        self.check(mid, 1, 0)

    def test_queued_initial_and_multiple_workers_cannot_claim_a_second_check(self):
        mid = self.plan()
        self.core.tick()
        eid = self.view(mid)['executions'][0]['execution_id']
        self.scan(self.quote())
        def claim(worker):
            try:
                return self.repo.claim(worker)
            finally:
                self.core.store.close_current_connection()
        with ThreadPoolExecutor(max_workers=2) as pool:
            claimed = [j for j in pool.map(claim, ['one', 'two']) if j]
        self.assertEqual([j['execution_id'] for j in claimed], [eid])
        self.finish(claimed[0])
        self.check(mid, 1, 0)

    def test_source_arriving_during_independent_initial_waits_for_its_real_evidence(self):
        mid = self.plan()
        self.core.tick()
        initial = self.repo.claim('already-running')
        document = self.quote(price=106)
        self.scan(document)
        self.assertIsNone(self.repo.claim('concurrent'))
        self.finish(initial, document)
        self.check(mid, 1, 1)

    def test_changed_price_during_independent_initial_creates_second_check(self):
        mid = self.plan()
        self.core.tick()
        initial = self.repo.claim('already-running')
        self.scan(self.quote(price=106))
        self.finish(initial, self.quote(price=102))
        self.finish()
        view = self.check(mid, 2, 1)
        self.assertEqual({d['condition_result'] for d in view['decisions']}, {'met', 'unmet'})

    def test_independent_initial_survives_restart_and_price_roundtrip(self):
        mid = self.plan()
        document = self.quote(price=105)
        self.core.tick()
        self.finish(independent=document)
        self.core.store.close()
        self.open()
        self.scan(document)
        self.check(mid, 1, 1)
        for price in (101, 105):
            self.now += 60
            self.scan(self.quote(price=price))
            self.finish()
        self.assertEqual(len(self.check(mid, 3, 2)['sources']), 3)

    def test_same_price_but_new_exchange_timestamp_is_separate_evidence(self):
        mid = self.plan()
        self.core.tick()
        self.finish(independent=self.quote(seconds=3, price=105))
        self.scan(self.quote(price=105))
        self.finish()
        self.assertEqual(len(self.core.get('alice', mid)['executions']), 2)

    def test_initial_failure_does_not_consume_valid_event(self):
        mid = self.plan()
        self.scan(self.quote(price=105))
        job = self.repo.claim('failed-initial')
        self.assertIn('baseline_review', job['question'])
        self.repo.finish(job['attempt_id'], job['lease_token'], {'status': 'failed', 'error': '合成执行失败'})
        self.core.tick()
        self.finish()
        v = self.core.get('alice', mid)
        self.assertCountEqual([r['status'] for r in v['executions']], ['failed', 'succeeded'])
        self.assertEqual(len(v['notifications']), 1)

    def test_two_mandates_same_scope_each_get_one_independent_check(self):
        a, b = self.plan('first-quote-left'), self.plan('first-quote-right')
        self.scan(self.quote(price=106))
        self.finish()
        self.finish()
        self.check(a, 1, 1)
        self.check(b, 1, 1)

    def test_pending_pair_survives_restart_but_not_pause_or_revision(self):
        mid = self.plan()
        self.scan(self.quote(price=106))
        self.core.store.close()
        self.open()
        self.core.tick()
        self.assertEqual(self.view(mid)['counts']['research'], 1)
        self.command(mid, 'pause')
        self.assertIsNone(self.repo.claim('during-pause'))
        self.command(mid, 'resume')
        self.core.tick()
        self.finish()
        view = self.core.get('alice', mid)
        self.assertEqual(len(view['notifications']), 1)
        self.assertCountEqual([r['status'] for r in view['executions']], ['cancelled', 'succeeded'])
        self.core.command('alice', mid, 'revise', {'request_key': 'new-quote-rule', 'expected_revision': 1,
            'expected_generation': view['generation'], 'goal': '新条件', 'scope': fixtures.SCOPE,
            'contact_note': '仅在应用内', 'contact_rule': dict(self.rule,
                condition=dict(self.rule['condition'], threshold=110))})
        self.core.tick()
        self.finish()
        self.assertIsNone(self.repo.claim('extra'))
        revised = self.core.get('alice', mid)
        self.assertEqual(len(revised['notifications']), 1)
        self.assertEqual([e['mandate_revision'] for e in revised['executions']].count(2), 1)
        self.assertCountEqual([d['condition_result'] for d in revised['decisions']], ['met', 'unmet'])

    def test_new_quote_replaces_waiting_pair_before_claim(self):
        mid = self.plan()
        self.scan(self.quote(price=106))
        queued = self.view(mid)['executions'][0]['execution_id']
        self.now += 60
        self.scan(self.quote(price=104))
        self.assertEqual(self.view(mid)['counts']['research'], 1)
        self.assertEqual(self.finish()['execution_id'], queued)
        v = self.core.get('alice', mid)
        self.assertEqual(len(v['sources']), 2)
        self.assertEqual(v['results'][0]['structured_result']['price_snapshot']['price'], 104)
        self.assertFalse(v['notifications'])
        self.assertIsNone(self.repo.claim('extra'))

    def test_superseded_catchup_before_first_tick_does_not_dispatch_obsolete_quote(self):
        self.core.sources.accept('alice', self.quote(price=106))
        mid = self.plan()
        self.now += 1
        self.scan(self.quote(price=103))
        self.finish()
        v = self.core.get('alice', mid)
        self.assertEqual([e['status'] for e in v['executions']], ['succeeded'])
        self.assertEqual(v['decisions'][0]['condition_result'], 'unmet')
        self.assertIsNone(self.repo.claim('extra'))

    def test_deferred_lease_can_pair_with_new_price_after_lunch(self):
        mid = self.plan()
        self.at('11:29:59')
        self.scan(self.quote(price=110))
        leased = self.repo.claim('morning')
        self.at('11:30')
        result = run_program(self.server(), leased['attempt_id'], leased['lease_token'])
        self.assertEqual(result['status'], 'queued')
        self.at('13:00')
        self.scan(self.quote(price=101))
        self.assertEqual(self.finish()['execution_id'], leased['execution_id'])
        self.assertIsNone(self.repo.claim('extra'))
        v = self.core.get('alice', mid)
        self.assertEqual([d['condition_result'] for d in v['decisions']], ['unmet'])
        self.assertFalse(v['notifications'])

    def test_interrupted_lease_never_counts_as_a_successful_check(self):
        mid = self.plan()
        self.scan(self.quote(price=105))
        self.repo.claim('interrupted', lease_seconds=5)
        self.now += 6
        self.repo.recover()
        self.core.tick()
        self.finish()
        v = self.core.get('alice', mid)
        self.assertCountEqual([e['status'] for e in v['executions']], ['interrupted', 'succeeded'])
        self.assertEqual(len(v['notifications']), 1)

    def test_new_source_during_initial_does_not_release_an_obsolete_alert(self):
        mid = self.plan()
        self.scan(self.quote(price=106))
        first = self.repo.claim('initial')
        original = self.core.bound_source(first['execution_id'])
        self.now += 1
        self.core.sources.accept('alice', self.quote(price=101))
        self.assertEqual(self.core.bound_source(first['execution_id']), original)
        self.record(first, original)
        self.core.tick()
        self.finish()
        self.assertIsNone(self.repo.claim('extra'))
        v = self.core.get('alice', mid)
        self.assertEqual(len(v['executions']), 2)
        self.assertEqual(len([r for r in v['results'] if r['stale']]), 1)
        self.assertFalse(v['notifications'])

    def test_queued_initial_alert_still_rechecks_source_before_delivery(self):
        mid = self.plan()
        self.scan(self.quote(price=106))
        with patch.object(self.core.notifications, 'tick'):
            self.finish()
        queued = self.core.get('alice', mid)['notifications']
        self.assertEqual(len(queued), 1)
        self.core.sources.accept('alice', self.quote(price=103))
        self.assertIsNone(self.core.notifications.reserve(queued[0]['decision_id']))
        self.assertEqual(self.core.get('alice', mid)['notifications'][0]['status'], 'cancelled')

    def test_previous_check_does_not_fire_again_after_pause_and_resume(self):
        mid = self.plan()
        self.scan(self.quote(price=106))
        self.finish()
        self.command(mid, 'pause')
        self.command(mid, 'resume')
        self.check(mid, 1, 1)

    def record(self, job, document):
        aid, token = job['attempt_id'], job['lease_token']
        ev = self.repo.save_evidence(aid, token, document)
        self.repo.finish(aid, token, {'status': 'succeeded', 'execution_id': job['execution_id'],
            'scope': document['scope'], 'summary': '受控取证', 'evidence_ids': [ev['evidence_id']]})

    def test_comparison_based_initial_cannot_strand_new_event_before_result_receipt(self):
        mid = self.create()
        initial = self.quote()
        self.scan(initial)
        job = self.repo.claim('comparison-baseline')
        self.record(job, initial)
        self.core.sources.accept('alice', self.quote(price=106))
        self.core.tick()
        self.core.tick()
        self.assertTrue(self.core.get('alice', mid)['baseline'])
        event = self.repo.claim('comparison-review')
        self.assertIsNotNone(event)
        self.assertEqual(self.core.bound_source(event['execution_id'])['values']['items'][0]['price'], 106)
        self.assertIsNone(self.repo.claim('extra'))

    def test_semantic_initial_with_identical_evidence_only_runs_once(self):
        mid = self.create()
        doc = self.quote(price=103)
        self.scan(doc)
        self.record(self.repo.claim('comparison-baseline'), doc)
        self.check(mid, 1, 0)

    def test_deferred_delivery_rechecks_quote_matched_after_initial_claim(self):
        mid = self.plan()
        self.core.tick()
        initial = self.repo.claim('unbound')
        price = self.quote(price=106)
        self.scan(price)
        with patch.object(self.core.notifications, 'tick'):
            self.finish(initial, price)
        item, = self.core.get('alice', mid)['notifications']
        self.core.sources.accept('alice', self.quote(price=101))
        self.assertIsNone(self.core.notifications.reserve(item['decision_id']))
        self.assertEqual(self.core.get('alice', mid)['notifications'][0]['status'], 'cancelled')

    def test_unbound_initial_can_receive_second_price_as_its_first_evidence(self):
        mid = self.plan()
        self.core.tick()
        initial = self.repo.claim('independent')
        self.scan(self.quote())
        self.now += 1
        current = self.quote(price=106)
        self.core.sources.accept('alice', current)
        self.core.tick()
        self.assertIsNone(self.repo.claim('must-wait-for-evidence'))
        self.finish(initial, current)
        self.check(mid, 1, 1)

    def test_another_provider_at_the_same_price_is_not_the_same_evidence(self):
        from huohuo.execution import digest
        mid = self.plan()
        self.core.tick()
        first = self.quote(price=105)
        self.finish(independent=first)
        other = dict(first['raw'], source='另一合成源')
        self.scan(dict(first, raw=other, source_hash=digest(other)))
        self.finish()
        self.check(mid, 2, 2)

    def test_outdated_source_replaced_after_unclaimed_lease_keeps_history(self):
        mid = self.plan()
        self.scan(self.quote(price=105))
        self.core.store.close()
        self.open()
        self.at('13:00')
        new = self.quote(price=105)
        self.scan(new)
        self.finish()
        original = self.check(mid, 1, 1)
        self.assertEqual(original['evidence'][0]['data_as_of'], new['data_as_of'])
        self.assertEqual(len(original['sources']), 1)

    def test_independent_old_quote_completed_after_newer_price_is_history_only(self):
        mid = self.plan()
        self.core.tick()
        first = self.repo.claim('later-result', lease_seconds=120)
        earlier = self.quote(price=106)
        self.now += 60
        self.scan(self.quote(price=103))
        self.finish(first, earlier)
        self.finish()
        v = self.core.get('alice', mid)
        self.assertEqual(len(v['executions']), 2)
        self.assertTrue(next(r['stale'] for r in v['results'] if r['run_id'] == first['attempt_id']))
        self.assertFalse(v['notifications'])

    def test_independent_newer_quote_is_not_suppressed_by_earlier_discovery(self):
        mid = self.plan()
        self.core.tick()
        first = self.repo.claim('later-quote')
        self.scan(self.quote(price=102))
        self.now += 2
        self.finish(first, self.quote(price=106))
        self.finish()
        v = self.check(mid, 2, 1)
        self.assertFalse(next(r['stale'] for r in v['results'] if r['run_id'] == first['attempt_id']))

    def test_identical_pinned_document_does_not_need_a_second_provider_hint(self):
        from huohuo.execution import digest
        mid = self.plan()
        doc = self.quote(price=106)
        raw = {k: v for k, v in doc['raw'].items() if k != 'source'}
        self.scan(dict(doc, raw=raw, source_hash=digest(raw)))
        self.finish()
        self.check(mid, 1, 1)

    def test_snapshot_first_event_uses_the_same_valid_quote(self):
        mid = self.plan(op='quote_snapshot')
        sc = dict(fixtures.SCOPE, operation='quote_snapshot')
        raw = {'data': {'diff': [{'f12': '600519', 'f2': 102, 'f18': 99, 'f124': int(self.now)}]}}
        doc = snapshot(sc, lambda _: (raw, 'https://example.invalid/quote'))
        self.scan(dict(doc, observed_at=datetime.fromtimestamp(self.now, timezone.utc).isoformat()))
        self.finish()
        self.check(mid, 1, 0)
