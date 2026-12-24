"""Provider wire format → search, exact lookup, portfolio scope and native receipts."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_entities import security_search as search
from huohuo.research_entities.tool_bridge import ResearchToolBridge


STOCKS = [
    ('sz', '001297', '合成能源', 'GP-A'),
    ('sz', '300147', '合成医药', 'GP-A'),
    ('sh', '688771', '合成影像', 'GP-A-KCB'),
    ('sh', '688321', '合成光学W', 'GP-A-KCB'),
    ('sh', '688826', '合成存储', 'GP-A-KCB'),
]
NAMES = ['合成能源', '合成医药', '合成影像', '合成光学', '合成存储']
CODES = [code for _, code, _, _ in STOCKS]


def reply(rows):
    wire = '^'.join(f'{market}~{code}~{name}~abc~{kind}' for market, code, name, kind in rows)
    return SimpleNamespace(text='v_hint=' + json.dumps(wire or 'N') + ';', raise_for_status=lambda: None)


class StockDiscoveryTests(unittest.TestCase):
    def setUp(self):
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        repo = Repository(Path(tmp.name) / 'test.sqlite')
        self.core = Mandates(repo, 'stock-discovery')
        self.addCleanup(self.core.store.close)
        self.bridge = ResearchToolBridge(repo, self.core.entities)
        self.request = self.enterContext(patch('requests.get', side_effect=self.suggestions))
        self.directory = self.enterContext(patch.object(search, 'load_catalog', side_effect=TimeoutError))
        self.enterContext(patch.object(search, 'load_exchange_catalog', side_effect=TimeoutError))
        self.enterContext(patch.object(search, 'load_fund_catalog', return_value=[
            {'基金代码': '099999', '基金简称': '合成基金', '基金类型': '指数型-股票'}]))

    def suggestions(self, url, *, params, timeout):
        self.assertEqual(url, search.SUGGEST_URL)
        query = params['q']
        if query == '临时断连':
            raise TimeoutError
        return reply([row for row in STOCKS if query == row[1] or query in row[2].casefold()])

    def test_name_code_and_star_markers_resolve_the_same_identity_in_both_tools(self):
        for i, (market, code, display, _) in enumerate(STOCKS):
            exchange = 'SSE' if market == 'sh' else 'SZSE'
            version = None
            for query in dict.fromkeys([NAMES[i], code, display] + (['合成光学-W', '合成光学w'] if i == 3 else [])):
                with self.subTest(query=query):
                    result = search.search(query)
                    self.assertEqual(result['status'], 'ok')
                    row, = result['candidates']
                    self.assertEqual((row['name'], row['kind'], row['instrument_key']),
                                     (display, 'stock', exchange + ':' + code))
                    self.assertEqual(row['attributes']['quantity_unit'], '股')
                    self.assertEqual(row['source_evidence'][0]['provider'], '腾讯证券搜索')
                    self.assertTrue(row['usable_for_confirmation'])
                    version = version or row['identity_version']
                    self.assertEqual(row['identity_version'], version)
                    lookup = self.bridge.run('alice', 'chat', query, 'security_lookup',
                                             {'code' if query == code else 'name': query})
                    self.assertEqual(lookup['status'], 'ok')
                    self.assertEqual(lookup['data']['entity']['entity_id'], 'SEC:CN:A:' + code)
        self.assertFalse(self.core.entities.current('alice', 'chat'))
        self.directory.assert_not_called()

    def test_only_supported_market_and_type_can_supply_star_aliases(self):
        self.request.side_effect = None
        self.request.return_value = reply([
            ('sh', '688100', '合成芯片-UW', 'GP-A-KCB'),
            ('sh', '689009', '合成设备WD', 'GP-A-KCB'),
            ('sh', '688201', '合成未知', 'GP-A-KCB-OTHER'),
            ('sz', '300147', '合成错市', 'GP-A-KCB'),
            ('sh', '600512', '合成错板', 'GP-A-KCB'),
            ('hk', '688101', '合成港股', 'GP-A-KCB'),
            ('sh', '68899', '合成短码', 'GP-A-KCB'),
            ('sz', '300888', '合成普通W', 'GP-A'),
            ('sh', '588100', '合成基金W', 'ETF'),
        ])
        rows = {r['code']: r for r in search.search('合成')['candidates']}
        self.assertEqual(set(rows), {'688100', '689009', '300888', '588100', '099999'})
        self.assertIn('合成芯片', rows['688100']['aliases'])
        self.assertIn('合成设备', rows['689009']['aliases'])
        self.assertNotIn('合成普通', rows['300888']['aliases'])
        self.assertNotIn('合成基金', rows['588100']['aliases'])
        self.assertEqual(rows['588100']['kind'], 'fund')

    def test_distinct_securities_sharing_a_short_name_are_not_automatically_chosen(self):
        self.request.side_effect = None
        self.request.return_value = reply([
            ('sh', '688101', '同名样本W', 'GP-A-KCB'),
            ('sh', '688102', '同名样本-U', 'GP-A-KCB'),
        ])
        result = self.bridge.run('alice', 'chat', 'ambiguous', 'security_lookup', {'name': '同名样本'})
        self.assertNotIn('entity', result['data'])
        self.assertTrue(result['data']['requires_confirmation'])
        self.assertEqual(len(result['data']['candidates']), 2)
        self.assertFalse(self.core.entities.current('alice', 'chat'))

    def test_shared_code_keeps_both_stock_and_fund_until_user_disambiguates(self):
        with patch.object(search, 'load_fund_catalog', return_value=[
                {'基金代码': CODES[0], '基金简称': '合成灵活配置A', '基金类型': '混合型'}]):
            result = self.bridge.run('alice', 'chat', 'code-only', 'security_lookup', {'code': CODES[0]})
            self.assertTrue(result['data']['requires_confirmation'])
            self.assertNotIn('entity', result['data'])
            self.assertEqual({item['entity_type_code'] for item in result['data']['candidates']},
                             {'ENTITY_01_01', 'ENTITY_01_02'})
            named = self.bridge.run('alice', 'chat', 'name-code', 'security_lookup',
                                    {'code': CODES[0], 'name': NAMES[0]})
            self.assertEqual(named['data']['entity']['entity_id'], 'SEC:CN:A:' + CODES[0])
            conflict = self.bridge.run('alice', 'chat', 'conflict', 'security_lookup',
                                       {'code': CODES[0], 'name': NAMES[1]})
            self.assertNotIn('entity', conflict['data'])
            result = self.core.entities.resolve('alice', 'chat', '分析我的持仓：' + CODES[0] + '、' + NAMES[1])
            first, second = result['discussion_subjects']
            self.assertIsNone(first['primary_entity_id'])
            self.assertEqual(first['resolution_status'], 'ambiguous')
            self.assertEqual({c['entity_type_code'] for c in first['candidates']}, {'ENTITY_01_01', 'ENTITY_01_02'})
            self.assertEqual(second['primary_entity_id'], 'SEC:CN:A:' + CODES[1])

    def test_fallback_directory_uses_same_display_alias_without_changing_the_code(self):
        self.request.side_effect = TimeoutError
        self.directory.side_effect = None
        self.directory.return_value = [{'code': '688321', 'name': '合成光学-W'}]
        found = self.bridge.run('alice', 'chat', 'fallback', 'security_lookup', {'name': '合成光学'})
        self.assertEqual(found['status'], 'ok')
        self.assertEqual(found['data']['entity']['canonical_name'], '合成光学-W')
        self.assertEqual(search.search('合成光学W')['candidates'][0]['code'], '688321')

    def record(self, command='holding', quantity=100):
        payload = {'ticker': CODES[3], 'name': NAMES[3], 'reason': '测试记录'}
        if command == 'holding':
            payload.update(quantity=quantity, cost_price=9.87, effective_at='2025-01-02T10:00:00+08:00')
        else:
            payload.update(remove=False)
        inv = self.core.investment
        preview = inv.preview('alice', {'command': command, 'payload': payload})
        inv.commit('alice', {'preview_id': preview['preview_id'], 'request_key': preview['preview_id']})

    def test_named_holdings_resolve_without_expanding_or_confirming_the_portfolio(self):
        self.record()
        entities = self.core.entities
        query = '帮我看下我的持仓：' + '、'.join(NAMES)
        result = entities.resolve('alice', 'chat', query, NAMES)
        self.assertEqual(result['collection_context'], {
            'USER_PORTFOLIO': {'status': 'ready', 'member_count': 1, 'fact_version': 1}})
        self.assertNotIn('cost_price', json.dumps(result))
        self.assertEqual(result['clarification_questions'], [])
        self.assertEqual(result['inferred_scope_status'], 'scope_ready')
        self.assertEqual(result['status'], 'pending_clarification')
        self.assertEqual([s['primary_entity_id'] for s in result['discussion_subjects']],
                         ['SEC:CN:A:' + code for code in CODES])
        self.assertFalse(entities.current('alice', 'chat'))
        choices = {s['subject_id']: s['primary_entity_id'] for s in result['discussion_subjects']}
        saved = entities.confirm('alice', 'chat', result['snapshot_id'], result['version'], choices, 'test:entities')
        self.assertEqual(len(saved['confirmations']), 5)
        again = entities.resolve('alice', 'chat', query, NAMES)
        self.assertFalse(again['requires_confirmation'])
        self.assertEqual(self.core.investment.read('alice')['version'], 1)
        self.assertFalse(entities.current('alice', 'another-chat'))
        self.assertFalse(entities.current('bob', 'chat'))

    def test_collection_only_is_private_and_distinguishes_empty_missing_and_read_errors(self):
        self.record('watchlist')
        self.record(quantity=0)
        resolve = self.core.entities.resolve
        mine = resolve('alice', 'chat', '看看我的持仓和我的自选')
        self.assertEqual(mine['collection_context']['USER_PORTFOLIO']['status'], 'empty')
        self.assertEqual(mine['collection_context']['USER_WATCHLIST']['status'], 'ready')
        self.assertNotIn(CODES[3], json.dumps(mine))
        self.assertEqual(mine['discussion_subjects'], [])
        self.assertFalse(mine['requires_confirmation'])
        other = resolve('bob', 'chat', '我的持仓')
        self.assertEqual(other['collection_context']['USER_PORTFOLIO'], {'status': 'not_recorded'})
        self.assertIn('未录入', ''.join(other['clarification_questions']))
        with patch.object(self.core.investment, 'read', side_effect=RuntimeError('private error')):
            broken = resolve('alice', 'chat', '我的持仓')
            self.assertEqual(broken['collection_context']['USER_PORTFOLIO'], {'status': 'unavailable'})
            self.assertIn('无法读取', ''.join(broken['clarification_questions']))
            self.assertNotIn('private error', json.dumps(broken))
        self.request.assert_not_called()

    def test_separated_list_uses_each_fragment_even_when_model_omits_them(self):
        query = '帮我分析这几只股票：' + '、'.join(NAMES)
        for supplied in (None, [], NAMES[:2]):
            with self.subTest(supplied=supplied):
                result = self.core.entities.resolve('alice', 'chat', query, supplied)
                self.assertEqual([s['primary_entity_id'] for s in result['discussion_subjects']],
                                 ['SEC:CN:A:' + code for code in CODES])
        self.assertEqual({call.kwargs['params']['q'] for call in self.request.call_args_list}, set(NAMES))

    def test_simple_lists_keep_original_order_and_ignore_account_details(self):
        from huohuo.research_entities.resolution import stock_list_mentions
        for query in ('帮我看下我的持仓，合成能源、合成医药', '我的持仓里合成能源，合成医药的走势怎么样？',
                      '我想分析一下我的持仓：合成能源、合成医药',
                      '请分析这两只股票：合成能源\n合成医药', '合成能源、合成医药的行情',
                      '帮我分析我的持仓：\n合成能源，合成医药。'):
            with self.subTest(query=query):
                self.assertEqual(stock_list_mentions(query), NAMES[:2])
        for query in ('我的持仓：合成能源100股、合成医药200股', '我的持仓：合成能源、合成医药，成本多少',
                      '看看我的持仓，风险、收益', '分析我的持仓：行业分布、集中度',
                      '看看我的持仓和我的自选', '我的持仓：' + '、'.join(NAMES * 3)):
            with self.subTest(query=query):
                self.assertEqual(stock_list_mentions(query), [])
                self.core.entities.resolve('alice', 'chat', query)
        self.request.assert_not_called()

    def test_explicit_name_and_code_aliases_share_one_subject_and_one_receipt(self):
        query = '帮我看下我的持仓：合成光学、688321、合成光学-W、合成存储'
        result = self.core.entities.resolve('alice', 'chat', query)
        first, other = result['discussion_subjects']
        self.assertEqual(first['primary_entity_id'], 'SEC:CN:A:688321')
        self.assertEqual(len(first['mention_ids']), 3)
        self.assertEqual(other['primary_entity_id'], 'SEC:CN:A:688826')
        choices = {first['subject_id']: first['primary_entity_id']}
        saved = self.core.entities.confirm('alice', 'chat', result['snapshot_id'], result['version'],
                                           choices, 'test:entities')
        self.assertEqual(len(saved['confirmations']), 1)

    def test_partial_lookup_keeps_valid_choices_and_distinguishes_outage_from_no_match(self):
        names = [NAMES[0], '临时断连', '未知样本', NAMES[-1]]
        query = '帮我看下我的持仓：' + '、'.join(names)
        result = self.core.entities.resolve('alice', 'chat', query, names)
        subjects = result['discussion_subjects']
        self.assertEqual([s['raw_text'] for s in subjects], names)
        self.assertEqual(subjects[1]['lookup_status'], 'unavailable')
        self.assertEqual(subjects[2]['lookup_status'], 'unavailable')
        questions = ''.join(result['clarification_questions'])
        self.assertIn('“临时断连”的证券目录暂不可用', questions)
        self.assertIn('“未知样本”的证券目录暂不可用', questions)
        self.assertNotIn('没有找到“临时断连”', questions)
        choices = {s['subject_id']: s['primary_entity_id'] for s in subjects if s['primary_entity_id']}
        saved = self.core.entities.confirm('alice', 'chat', result['snapshot_id'], result['version'],
                                           choices, 'test:entities')
        self.assertEqual(len(saved['confirmations']), 2)
        self.assertEqual(self.core.investment.read('alice')['version'], 0)

    def test_unavailable_directory_allows_clarification_but_no_identity(self):
        self.request.side_effect = TimeoutError
        entities = self.core.entities
        result = entities.resolve('alice', 'chat', '分析我的持仓：合成能源、合成医药')
        self.assertEqual(result['provider_status'], 'unavailable')
        view = entities.snapshot('alice', 'chat', result['snapshot_id'], result['version'])
        subjects = view['discussion_subjects']
        self.assertEqual([s['lookup_status'] for s in subjects], ['unavailable', 'unavailable'])
        self.assertTrue(all(not s['candidates'] for s in subjects))
        with self.assertRaises(Invalid):
            entities.confirm('alice', 'chat', result['snapshot_id'], result['version'],
                             {subjects[0]['subject_id']: 'SEC:CN:A:' + CODES[0]}, 'test:entities')
        self.assertFalse(entities.current('alice', 'chat'))
