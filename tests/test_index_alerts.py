"""指数点位使用隔离业务库、真实行情解析器及合成来源。"""
from copy import deepcopy
from datetime import datetime, timezone
from unittest import TestCase
from unittest.mock import patch

import test_initial_quote as initial
import test_intraday_mandates as intraday
from huohuo.contracts import Invalid, scope
from huohuo.execution import digest
from huohuo.market import MarketData
from huohuo.market.provider import dispatch
from huohuo.research_partner.contact_rules import compile_rule
from huohuo.research_partner.market_freshness import fresh_for_contact
from huohuo.research_partner.market_sources import collect_market, validate_market_document
from huohuo.research_partner.price_execution import eligible


CASES = [
    ('上证指数', 'INDEX:SSE:000001', 'SSE', '000001'),
    ('深证成指', 'INDEX:SZSE:399001', 'SZSE', '399001'),
    ('创业板指', 'INDEX:CHINEXT', 'SZSE', '399006'),
    ('沪深300', 'INDEX:CSI300', 'SSE', '000300'),
]
INDEX = dict(entity_id='INDEX:SSE:000001', exchange='SSE', operation='market_quote')
BANK = dict(entity_id='SEC:CN:A:000001', exchange='SZSE', operation='market_quote')
RULE = dict(mode='condition', condition=dict(type='numeric', metric='price', operator='<=', threshold=3500))


def east_row(stamp, value=3490, code='000001', market=1, name='上证指数'):
    return dict(f2=value, f12=code, f13=market, f14=name, f18=3510, f124=stamp)


def sina_line(symbol, stamp, price):
    fields = ['上证指数', '3510', '3510', str(price)] + ['0'] * 26 + stamp.split()
    return 'var hq_str_' + symbol + '="' + ','.join(fields) + '";'


class IndexAlerts(TestCase):
    open = intraday.IntradayTests.open
    at = intraday.IntradayTests.at
    view = intraday.IntradayTests.view
    server = intraday.IntradayTests.server
    no_scan = intraday.IntradayTests.no_scan
    check = initial.InitialQuoteTests.check
    finish = initial.InitialQuoteTests.finish
    scan = initial.InitialQuoteTests.scan

    def setUp(self):
        initial.InitialQuoteTests.setUp(self)
        self.core.entities.directory = lambda: {'status': 'ok', 'rows': [
            {'code': '000001', 'name': '平安银行'}], 'source': {'provider': 'fixture'}}

    def confirm(self, query='上证指数', eid=INDEX['entity_id'], session='index-chat'):
        e = self.core.entities
        s = e.resolve('alice', session, query)
        mention = next(m for m in s['mentions'] if eid in m['candidate_entity_ids'])
        return e.confirm('alice', session, s['snapshot_id'], s['version'],
                         {mention['mention_id']: eid}, 'answer')['confirmations'][0]

    def body(self, sc=INDEX, name='上证指数'):
        c = self.confirm(name, sc['entity_id'])
        return dict(session_id='index-chat', confirmation_id=c['confirmation_id'], scope=sc,
                    goal=name+'跌至3500点提醒我', contact_note='到点提醒', request_key='index-alert',
                    source_message_ref='turn:index', contact_rule=RULE)

    def create(self, **changes):
        return self.core.create('alice', self.body() | changes)['mandate']['mandate_id']

    def market(self):
        return MarketData(provider=dispatch, now=lambda: datetime.fromtimestamp(self.now, timezone.utc).isoformat())

    def quote(self, value=3490, seconds=0):
        with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': [
                east_row(self.now - seconds, value)]}}), patch('huohuo.market.quotes.read', return_value=''):
            return collect_market(INDEX, self.market())

    def test_confirmation_preflight_and_each_route(self):
        for name, eid, exchange, code in CASES:
            with self.subTest(index=name):
                c = self.confirm(name, eid)
                self.assertEqual(c['operations'], ['market_quote'])
                self.assertEqual((c['execution_entity_id'], c['exchange']), (eid, exchange))
                sc = dict(INDEX, entity_id=eid, exchange=exchange)
                preview = self.core.preflight_create('alice', self.body(sc, name))
                self.assertEqual(preview['status'], 'ready')
                self.assertIn(name, preview['index_label'])
                self.assertIn(code, preview['index_label'])
                market = int(exchange == 'SSE')
                with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': [
                        east_row(self.now, 4000, code, market, name)]}}) as read, \
                     patch('huohuo.market.quotes.read', return_value=''):
                    doc = collect_market(sc, self.market())
                self.assertEqual(read.call_args.args[1]['secids'], f'{market}.{code}')
                self.assertEqual(doc['status'], 'ok')
                self.assertEqual(doc['values']['items'][0]['units']['price'], 'point')
                self.assertTrue(fresh_for_contact(doc, sc, self.now))
        for query, eid in [('000300.SH', 'INDEX:CSI300'), ('深成指', 'INDEX:SZSE:399001')]:
            self.assertEqual(self.confirm(query, eid)['execution_entity_id'], eid)

    def test_first_met_once_resume_after_unmet_and_persist_old_points(self):
        body = self.body()
        first = self.core.create('alice', body)
        mid = first['mandate']['mandate_id']
        preview = self.core.preflight_create('alice', dict(body, request_key='duplicate'))
        self.assertEqual(preview['data']['mandate']['mandate_id'], mid)
        self.assertEqual(first['execution_mode'], 'program_price')
        self.assertEqual(first['revision']['contact_policy']['notify_on'], 'transition')
        self.assertEqual(first['revision']['contact_policy']['cooldown_seconds'], 3600)
        self.assertIn('3500 点', first['contact_rule_description'])
        for i, (time, price, sent) in enumerate([
                ('09:31', 3490, 1), ('09:32', 3480, 1), ('10:35', 3501, 1), ('10:36', 3500, 2)], 1):
            self.at(time)
            self.scan(self.quote(price))
            self.finish()
            view = self.check(mid, i, sent)
            result = view['results'][0]['structured_result']
            self.assertEqual(result['metrics']['price']['unit'], 'point')
            snap = result['price_snapshot']
            self.assertEqual((snap['security'], snap['unit'], snap['price']), ('000001.SH', 'point', price))
            self.assertIn('点', result['summary'])
            self.assertNotIn('元/股', str(result))
            if i == 1:
                self.core.store.close()
                self.open()
        self.assertEqual({d['condition_result'] for d in view['decisions']}, {'met', 'unmet'})
        from huohuo.notifications.presentation import decision_message
        messages = [decision_message(self.core.store, d['decision_id']) for d in view['decisions']
                    if d['decision'] == 'send']
        self.assertEqual(len(messages), 2)
        for message in messages:
            self.assertIn('上证指数', message['title'])
            self.assertIn('3500 点', message['body'])
            self.assertNotIn('元', str(message))

    def test_first_worker_quote_is_not_replayed_by_discovery(self):
        mid = self.create()
        self.core.tick()
        quote = self.quote()
        self.finish(independent=quote)
        self.check(mid, 1, 1)
        self.at('09:32')
        self.scan(quote)
        self.check(mid, 1, 1)
        self.at('09:33')
        self.scan(self.quote(3479))
        self.finish()
        self.check(mid, 2, 1)

    def test_equality_for_all_directions_and_reentry_inside_cooldown(self):
        ids = {}
        for i, op in enumerate(('>', '>=', '<', '<=')):
            rule = dict(RULE, condition=dict(RULE['condition'], operator=op))
            ids[op] = self.create(contact_rule=rule, request_key=f'operator-{i}',
                                  source_message_ref=f'turn:op-{i}')
        for i, (time, price) in enumerate([('09:31', 3500), ('09:32', 3499), ('09:33', 3501),
                                            ('09:34', 3500)], 1):
            self.at(time)
            self.scan(self.quote(price))
            for _ in ids:
                self.finish()
            for op, mid in ids.items():
                sent = int(i >= {'>': 3, '>=': 1, '<': 2, '<=': 1}[op])
                self.check(mid, i, sent)

    def test_wait_for_open_stale_or_unavailable_then_recover_without_false_reentry(self):
        self.at('09:20')
        mid = self.create()
        self.no_scan()
        self.assertEqual(self.view(mid)['monitoring']['state'], 'waiting_open')
        self.at('09:30')
        self.assertNotEqual(self.core.sources.discover(lambda sc: self.quote(seconds=60))['status'], 'ok')
        self.assertEqual(self.view(mid)['monitoring']['state'], 'awaiting_quote')
        self.at('09:31')
        self.scan(self.quote())
        self.finish()
        self.check(mid, 1, 1)
        self.at('11:45')
        self.no_scan()
        self.at('13:00')
        for age in (60, 181, -1):
            self.assertFalse(fresh_for_contact(self.quote(seconds=age), INDEX, self.now))
        self.assertNotEqual(self.core.sources.discover(lambda sc: self.quote(seconds=181))['status'], 'ok')
        self.check(mid, 1, 1)
        self.at('13:01')
        self.scan(self.quote(3485))
        self.finish()
        self.check(mid, 2, 1)

    def test_same_code_stock_and_index_use_separate_quotes_and_receipts(self):
        market = self.market()
        with patch('huohuo.market.quotes.read_json', side_effect=[
                {'data': {'diff': [east_row(self.now, 12, market=0, name='平安银行')]}},
                {'data': {'diff': [east_row(self.now)]}}]) as source, patch('huohuo.market.quotes.read', return_value=''):
            for sc, price, unit in [(BANK, 12, 'CNY/share'), (INDEX, 3490, 'point'), (BANK, 12, 'CNY/share')]:
                row = collect_market(sc, market)['values']['items'][0]
                self.assertEqual((row['price'], row['units']['price']), (price, unit))
            self.assertEqual(source.call_count, 2)
        body = self.body()
        stock = self.confirm('平安银行股票', BANK['entity_id'])
        with self.assertRaises(Invalid):
            self.core.preflight_create('alice', dict(body, confirmation_id=stock['confirmation_id']))
        with self.assertRaises(Invalid):
            self.core.preflight_create('alice', dict(body, scope=BANK))

    def test_wrong_market_missing_and_ambiguous_rows_do_not_trigger(self):
        for rows in [[east_row(self.now, market=0)], [east_row(self.now, market=None)],
                     [east_row(self.now), east_row(self.now, 3800)], [east_row(None)]]:
            with self.subTest(rows=rows), patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': rows}}), \
                 patch('huohuo.market.quotes.read', return_value=sina_line('sz000001','2025-12-18 09:31:00',12)):
                self.assertNotEqual(collect_market(INDEX, self.market())['status'], 'ok')
        with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': [east_row(self.now, market=0)]}}), \
             patch('huohuo.market.quotes.read', return_value=sina_line('sh000001','2025-12-18 09:31:00',3490)):
            doc = collect_market(INDEX, self.market())
            self.assertEqual(doc['values']['items'][0]['source'], 'sina')
            self.assertTrue(fresh_for_contact(doc, INDEX, self.now))

    def test_invalid_unit_source_symbol_and_delayed_rows_not_evidence(self):
        doc = self.quote()
        for change in [dict(units={'price': 'CNY/share'}), dict(source_symbol='0.000001'),
                       dict(index_id='INDEX:CSI300'), dict(source='sina'), dict(delayed=True),
                       dict(source='eastmoney_delayed'), dict(price=0), dict(price=True)]:
            bad = deepcopy(doc)
            bad['raw']['data']['items'][0].update(change)
            bad['source_hash'] = digest(bad['raw'])
            with self.subTest(change=change):
                self.assertFalse(fresh_for_contact(bad, INDEX, self.now))
                with self.assertRaises(Invalid):
                    validate_market_document(bad, INDEX)

    def test_only_explicit_numeric_point_rules_and_supported_scopes(self):
        for changes in [dict(entity_id='INDEX:CSI500'), dict(entity_id='INDEX:HSI:HSTECH'),
                        dict(entity_id='INDEX:000001'), dict(exchange='SZSE'), dict(operation='quote_snapshot')]:
            with self.assertRaises(Invalid):
                scope(dict(INDEX, **changes))
        for changes in [dict(metric='pct_change'), dict(operator='!='), dict(threshold=0), dict(threshold=-1)]:
            with self.assertRaises(Invalid):
                compile_rule(dict(RULE, condition=RULE['condition'] | changes), INDEX, ['app'])
        body = self.body()
        base = {k:v for k,v in body.items() if k != 'contact_rule'}
        for changes in [{}, dict(contact_rule={'mode':'due_reminder','time':'09:35'}),
                        dict(contact_rule=dict(RULE, notify_on='level')),
                        dict(contact_rule=dict(RULE, condition={'type':'semantic','claim':'notable_change'})),
                        dict(contact_condition=dict(RULE['condition'], unit='CNY/share'))]:
            for handler in (self.core.preflight_create, self.core.create):
                with self.subTest(changes=changes), self.assertRaises(Invalid):
                    handler('alice', base | changes)
        self.assertFalse(self.core.list('alice')['items'])
        with self.assertRaises(Invalid):
            self.repo.request_research('alice', 'raw', INDEX, '临时直接提交')
        compiled = compile_rule(RULE, INDEX, ['app'])
        self.assertTrue(eligible(dict(scope=INDEX, contact_policy=compiled)))
        self.assertFalse(eligible(dict(scope=BANK, contact_policy=compiled)))

    def test_revise_keeps_original_snapshot_and_rejects_legacy_time_bypass(self):
        mid = self.create()
        self.scan(self.quote())
        self.finish()
        args = dict(request_key='change-alert', expected_generation=0, expected_revision=1, goal='调整提醒',
                    scope=INDEX, contact_note='应用内')
        for time in [None, '10:00']:
            with self.assertRaises(Invalid):
                self.core.command('alice', mid, 'revise', dict(args, reminder_time=time))
        new = dict(RULE, condition=dict(RULE['condition'], threshold=3550))
        self.core.command('alice', mid, 'revise', dict(args, contact_rule=new))
        view = self.core.get('alice', mid)
        self.assertIn('3550 点', view['contact_rule_description'])
        self.assertIn('3500 点', view['results'][0]['structured_result']['price_snapshot']['rule'])

    def test_explicit_point_request_does_not_reuse_same_number_stock(self):
        stock = self.confirm('000001股票', BANK['entity_id'])
        entities = self.core.entities
        for query in ('000001 指数到 3500 点', '000001 不高于 3500 点提醒我', '000001点位'):
            found = entities.resolve('alice', 'index-chat', query)
            with self.subTest(query=query):
                self.assertTrue(found['requires_confirmation'])
                self.assertEqual(found['mentions'][0]['candidate_entity_ids'], [INDEX['entity_id']])
        ordinary = entities.resolve('alice', 'index-chat', '000001报价')
        self.assertEqual(ordinary['mentions'][0]['confirmation']['confirmation_id'], stock['confirmation_id'])

    def test_new_index_with_unchanged_threshold_gets_its_own_first_alert(self):
        mid = self.create()
        self.scan(self.quote())
        self.finish()
        view = self.check(mid, 1, 1)
        self.at('09:32')
        sc = dict(INDEX, entity_id='INDEX:CHINEXT', exchange='SZSE')
        c = self.confirm('创业板指', sc['entity_id'])
        args = dict(request_key='switch-index', expected_generation=view['generation'], expected_revision=1,
                    session_id='index-chat', confirmation_id=c['confirmation_id'], scope=sc,
                    goal='监控创业板指', contact_note='点位提醒')
        with self.assertRaises(Invalid):
            self.core.command('alice', mid, 'revise', args)
        self.core.command('alice', mid, 'revise', dict(args, contact_rule=RULE))
        with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': [
                east_row(self.now, 3400, '399006', 0, '创业板指')]}}), patch('huohuo.market.quotes.read', return_value=''):
            self.scan(collect_market(sc, self.market()))
        self.finish()
        view = self.check(mid, 2, 2)
        self.assertEqual({s['structured_result']['price_snapshot']['security'] for s in view['results']},
                         {'399006.SZ', '000001.SH'})
        self.assertEqual(len({d['condition_key'] for d in view['decisions']}), 2)
        rows = intraday.history_page(self.core, 'alice', mid, 'activity')['executions']
        self.assertEqual([r['mandate_revision'] for r in rows], [2, 1])
        self.assertIn('创业板指', rows[0]['subject_label'])
        self.assertIn('上证指数', rows[1]['subject_label'])

    def test_backwards_index_stamp_and_conflicting_same_instant_do_not_replace_latest_quote(self):
        mid = self.create()
        self.scan(self.quote(3510))
        self.finish()
        self.check(mid, 1, 0)
        self.at('09:32')
        self.scan(self.quote(3510))
        self.at('09:33')
        with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': []}}), \
             patch('huohuo.market.quotes.read', return_value=sina_line('sh000001', '2025-12-18 09:31:30', 3490)):
            older = collect_market(INDEX, self.market())
        self.assertTrue(fresh_for_contact(older, INDEX, self.now))
        self.assertNotEqual(self.core.sources.discover(lambda sc: older)['status'], 'ok')
        with self.assertRaises(Invalid):
            self.core.sources.accept('alice', self.quote(3499, seconds=60))
        self.assertEqual(len(self.check(mid, 1, 0)['sources']), 1)
        self.at('09:34')
        self.scan(self.quote(3490))
        self.finish()
        self.check(mid, 2, 1)

    def test_revised_threshold_only_over_lunch_checks_again_on_unchanged_quote(self):
        mid = self.create(contact_rule=dict(RULE, condition=dict(RULE['condition'], threshold=3400)))
        self.scan(self.quote())
        self.finish()
        view = self.check(mid, 1, 0)
        self.at('12:10')
        args = dict(request_key='revise-threshold', expected_revision=1, expected_generation=view['generation'],
                    goal=view['revision']['goal'], contact_note='到点提醒', scope=INDEX, contact_rule=RULE)
        self.core.command('alice', mid, 'revise', args)
        self.no_scan()
        self.at('13:00')
        self.scan(self.quote())
        job = self.repo.claim('worker')
        self.assertIsNotNone(job)
        from huohuo.research_partner.model_admission import run_program
        run_program(self.server(), job['attempt_id'], job['lease_token'], lambda sc: self.quote())
        self.core.tick()
        self.check(mid, 2, 1)

    def test_stock_and_index_never_share_priority_or_malformed_market_identity(self):
        from huohuo.notifications import priority
        from huohuo.research_partner import research_priority
        mid = self.create()
        for module in (priority, research_priority):
            self.assertEqual(module._subject_tickers(self.core.store, mid, 1), set())
        for market in [1, None]:
            with patch('huohuo.market.quotes.read_json', return_value={'data': {'diff': [
                    east_row(self.now, market=market)]}}), patch('huohuo.market.quotes.read', return_value=''):
                self.assertNotEqual(collect_market(BANK, self.market())['status'], 'ok')

    def test_stock_explicit_suffix_outweighs_an_unrelated_point_number(self):
        self.confirm('000001指数')
        for query in ('000001股票，等大盘跌到3500点再看', '000001股价跌破10元提醒我',
                      '000001的股价不高于10元', '000001指数基金', '000001基金', '000001ETF'):
            with self.subTest(query=query):
                r = self.core.entities.resolve('alice', 'index-chat', query)
                self.assertNotIn(INDEX['entity_id'], r['mentions'][0]['candidate_entity_ids'])
                self.assertTrue(r['requires_confirmation'])

    def test_explicit_etf_request_never_reuses_the_tracked_index_confirmation(self):
        self.confirm('上证指数')
        result = self.core.entities.resolve('alice', 'index-chat', '上证指数的ETF跌破4元提醒我')
        self.assertTrue(result['requires_confirmation'])
        self.assertFalse(any(m.get('confirmation', {}).get('entity_id') == INDEX['entity_id']
                             for m in result['mentions']))

    def test_reentry_exactly_at_cooldown_boundary(self):
        mid = self.create()
        for i, (time, price) in enumerate([('09:31', 3490), ('10:30', 3502), ('10:31', 3500)], 1):
            self.at(time)
            self.scan(self.quote(price))
            self.finish()
            self.check(mid, i, 1 if i < 3 else 2)

    def test_existing_index_cannot_be_bound_to_investment_context(self):
        from huohuo.investment.service import Investment
        inv = Investment(self.core.store)
        ticket = inv.preview('alice', {'command': 'watchlist', 'payload': {
            'ticker': '600519', 'name': '贵州茅台', 'reason': '受控验证', 'remove': False}})
        inv.commit('alice', {'preview_id': ticket['preview_id'], 'request_key': 'index-binding'})
        mid = self.create()
        self.core.tick()
        before = self.view(mid)
        for collection in ('holdings', 'watchlist'):
            with self.assertRaisesRegex(Invalid, '指数'):
                self.core.investment_binding.bind('alice', {
                    'mandate_id': mid, 'mode': 'dynamic', 'collection': collection,
                    'expected_revision': 1, 'expected_generation': before['generation'],
                    'expected_fact_version': inv.read('alice')['version'], 'request_key': 'bind-' + collection})
        after = self.view(mid)
        for field in ('generation', 'revision', 'executions'):
            self.assertEqual(after[field], before[field])

    def pending_alert(self):
        mid = self.create()
        self.scan(self.quote())
        with patch.object(self.core.notifications, 'tick'):
            self.finish()
        queued, = self.core.get('alice', mid)['notifications']
        return mid, queued['decision_id']

    def test_pending_alert_loses_trading_calendar(self):
        mid, decision = self.pending_alert()
        self.trading = None
        self.assertIsNone(self.core.notifications.reserve(decision))
        self.assertEqual(self.core.get('alice', mid)['notifications'][0]['status'], 'cancelled')

    def test_pending_alert_loses_eligibility_on_same_timestamp_conflict(self):
        mid, decision = self.pending_alert()
        self.at('09:32')
        conflict = self.core.sources.discover(lambda _: self.quote(3510, seconds=60))
        self.assertNotEqual(conflict['status'], 'ok')
        self.at('09:33')
        retry = self.core.sources.discover(lambda _: self.quote(3490, seconds=120))
        self.assertNotEqual(retry['status'], 'ok')
        self.assertIsNone(self.core.notifications.reserve(decision))
        self.assertEqual(self.core.get('alice', mid)['notifications'][0]['status'], 'cancelled')
        self.at('09:34')
        self.scan(self.quote(3510))
        self.finish()
        self.assertEqual(self.view(mid)['decisions'][0]['condition_result'], 'unmet')

    def test_event_claimed_before_break_is_deferred_and_resumes_on_fresh_quote(self):
        self.at('11:28')
        mid = self.create()
        self.scan(self.quote(3510))
        self.finish()
        self.at('11:29:59')
        self.scan(self.quote(3490))
        job = self.repo.claim('before-break')
        self.at('11:30')
        result = initial.run_program(self.server(), job['attempt_id'], job['lease_token'])
        self.assertEqual(result['status'], 'queued')
        self.assertIsNone(self.repo.claim('during-break'))
        self.at('13:00')
        self.scan(self.quote(3490))
        self.finish()
        self.check(mid, 2, 1)
