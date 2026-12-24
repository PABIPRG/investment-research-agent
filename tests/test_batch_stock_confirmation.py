"""Fixed multi-market discovery and confirmation regressions. No network or real account."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from huohuo.contracts import Invalid, scope
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.research_entities import security_search as search
from huohuo.research_entities.confirmation import EntityConfirmation
from huohuo.research_entities.tool_bridge import ResearchToolBridge
from test_stock_discovery import reply


MAINLAND = [
    ('sz', '001280', '中国铀业', 'GP-A'),
    ('sz', '300149', '睿智医药', 'GP-A'),
    ('sh', '688775', '影石创新', 'GP-A-KCB'),
    ('sh', '688322', '奥比中光W', 'GP-A-KCB'),
    ('sh', '688825', '长鑫科技', 'GP-A-KCB'),
    ('sz', '002594', '比亚迪', 'GP-A'),
    ('sz', '002402', '和而泰', 'GP-A'),
    ('sz', '000001', '平安银行', 'GP-A'),
    ('sh', '601318', '中国平安', 'GP-A'),
]
FIVE = ['中国铀业', '睿智医药', '影石创新', '奥比中光', '长鑫科技']
SEVEN = FIVE + ['贝特瑞', '腾讯控股']
QUERY = '帮我看一下' + '、'.join(SEVEN[:-1]) + '和腾讯控股，最近有什么变化？'


def exchange_rows(exchange):
    if exchange == 'BSE':
        return [dict(exchange='BSE', code=code, name=name, kind='stock', attributes={'currency': 'CNY'})
                for code, name in [('920185', '贝特瑞'), ('920002', '万达轴承'),
                                   ('920982', '锦波生物'), ('920799', '艾融软件')]]
    assert exchange == 'HKEX'
    return [dict(exchange='HKEX', code=code, name=name, kind='stock',
                 attributes={'currency': ccy, 'isin': isin, **({'rmb_counter':'81211'} if code == '01211' else {})})
            for code, name, ccy, isin in [
        ('01211', 'BYD COMPANY', 'HKD', 'CNE100000296'), ('81211', 'BYD COMPANY-R', 'CNY', 'CNE100000296'),
        ('00285', 'BYD ELECTRONIC', 'HKD', 'HK0285041858'), ('00700', 'TENCENT', 'HKD', 'KYG875721634'),
        ('00001', 'CKH HOLDINGS', 'HKD', 'KYG217651051')]]


class LocalCase(unittest.TestCase):
    def setUp(self):
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.now = 10000
        self.repo = Repository(Path(tmp.name) / 'test.sqlite', clock=lambda: self.now)
        self.core = Mandates(self.repo, 'batch')
        self.addCleanup(self.core.store.close)
        self.entities = self.core.entities

    def resolve(self, text, mentions=None):
        return self.entities.resolve('alice', 'chat', text, mentions)

    @staticmethod
    def args(snapshot):
        return ('alice', 'chat', snapshot['snapshot_id'], snapshot['version'])

    def submit(self, snapshot, selected, call='save', **kwargs):
        return self.entities.confirm(*self.args(snapshot), selected, call, **kwargs)


class DiscoveryTests(LocalCase):
    def setUp(self):
        super().setUp()
        self.enterContext(patch.object(search, 'load_exchange_catalog', create=True, side_effect=exchange_rows))
        self.enterContext(patch.object(search, 'load_catalog', return_value=[
            {'code': row[1], 'name': row[2]} for row in MAINLAND]))
        self.enterContext(patch.object(search, 'load_fund_catalog', return_value=[
            {'基金代码': code, '基金简称': '测试基金' + code, '基金类型': '股票型'}
            for code in ('007000', '012111')]))
        self.enterContext(patch('requests.get', side_effect=self.suggest))

    def suggest(self, url, *, params, timeout):
        self.assertEqual(url, search.SUGGEST_URL)
        keyword = params['q']
        return reply([s for s in MAINLAND if keyword == s[1] or keyword in s[2].casefold()])

    def test_saved_research_phrases_are_not_security_names(self):
        from huohuo.research_entities.stock_list import directory_fragments, stock_list_mentions
        cases = json.loads((Path(__file__).parent/"fixtures/stock-research-cases.json").read_text())
        for query in [*cases["documents"],"看看沪深和北交所的行情，排除港股。"]:
            with self.subTest(query=query):
                self.assertEqual(stock_list_mentions(query),[])
                self.assertEqual(directory_fragments(query),[])
                self.assertFalse(self.resolve(query).get('explicit_stock_list'))
        self.assertEqual(stock_list_mentions('请核对600519、000858的更正公告'), ['600519','000858'])
        for text,names in cases["lists"]:
            self.assertEqual(stock_list_mentions(text), names, text)
            self.assertTrue(self.resolve(text).get('explicit_stock_list'), text)
        self.assertEqual(stock_list_mentions('帮我核对中国铀业、睿智医药的更正公告，看看会怎样影响股价'),
                         ['中国铀业','睿智医药'])

    def test_single_question_only_sends_security_fragments_to_the_directory(self):
        from huohuo.data_plane import create_data_plane
        from huohuo.data_plane.providers.directory import DirectoryProvider
        registry, gateway, _ = create_data_plane(self.core.store)
        registry.register(DirectoryProvider())
        self.enterContext(patch.object(gateway.limiter, 'acquire', return_value=True))
        self.entities.directory_gateway = gateway
        for text, keyword, expected in [
            ('帮我核对股票002594的财报', '002594', 'SEC:CN:A:002594'),
            ('我的股票是688775', '688775', 'SEC:CN:A:688775'),
            ('看看股票920185.BJ的财报', '920185', 'SEC:CN:A:920185'),
            ('核对00700的财报', '00700', 'SEC:HK:00700'),
            ('核对1211.HK的财报', '01211', 'SEC:HK:01211'),
            ('看看股票002594股价', '002594', 'SEC:CN:A:002594'),
            ('看看00700.HK股价', '00700', 'SEC:HK:00700'),
            ('帮我看看影石创新的财报', '影石创新', '688775'),
            ('我想看看影石创新的股价', '影石创新', '688775'),
            ('研究比亚迪的业绩和走势', '比亚迪', '002594'),
            ('影石创新，我的成本是十元', '影石创新', '688775'),
            ('帮我查下影石创新最近的公告', '影石创新', '688775'),
            ('我买了300149成本十元备注测试甲', '300149', '300149'),
        ]:
            for mentions in (None, [text]):
                with self.subTest(text=text, mentions=mentions), patch('requests.get') as get:
                    search.reset_cache()
                    get.side_effect = lambda url,params,timeout,**opts: self.suggest(url,params=params,timeout=timeout)
                    subjects = self.resolve(text, mentions)['discussion_subjects']
                    self.assertEqual([c.kwargs['params']['q'] for c in get.call_args_list], [keyword])
                    self.assertTrue(any(c['entity_id'].endswith(expected) for s in subjects for c in s['candidates']))

    def test_no_outbound_text_for_account_details_amounts_or_false_code_hints(self):
        for text, hints in [
            ('我的持仓成本十万元', None), ('我买了五百股', None), ('备注仅供自己看', None),
            ('总金额123456元', ['123456']), ('成交数量123456股', None),
            ('我的成本是123456.78', None), ('账户123456', ['123456']),
            ('备注测试甲', ['备注测试甲']), ('成本十元、我的备注', ['成本十元','我的备注']),
            ('我的持仓成本十万元', ['十万元']),('备注给孩子留着', ['给孩子']),
            ('备注写了123456', ['123456']),('证券账户尾号是123456', None),
            ('account:123456', ['123456']),('我有123456', None),
            ('123456是我买的数量', ['123456']), ('300149块钱', None),
            ('别让别人知道', None), ('我觉得很好', None), ('这个是测试数据', None),
            ('看看比亚迪能不能买', ['比亚迪能不能买']),
            ('这是孩子的学费', ['孩子的学费']), ('请帮我保守秘密', None),
            ('这是我的私人资料', ['私人资料']),('备注：请保密，密码为654321', ['请保密','654321']),
        ]:
            with self.subTest(text=text), patch('requests.get') as get:
                self.resolve(text, hints)
                get.assert_not_called()
        with patch('requests.get') as get:
            search.search('我的成本十元备注测试甲')
            search.search('我买了300149成本十元备注测试甲')
            get.assert_not_called()
        with patch('requests.get') as get:
            search.reset_cache()
            get.side_effect = lambda url,params,timeout,**opts: self.suggest(url,params=params,timeout=timeout)
            self.resolve('请看看腾讯控股，备注测试甲，成本为123456', ['腾讯控股','测试甲','123456'])
            self.assertEqual([c.kwargs['params']['q'] for c in get.call_args_list], ['腾讯控股'])

    def test_shortened_account_number_never_reaches_a_suggestion_endpoint(self):
        from huohuo.research_entities.research_scope import research_scope
        with patch('requests.get') as net, research_scope('primary', catalog_only=True):
            for name in ('622202','私房钱','年底买房首付'):
                search.search(name)
                self.resolve(name)
            self.assertEqual(search.search('688775')['candidates'][0]['code'], '688775')
            self.assertTrue({'002594','01211','81211'} <= {r['code'] for r in search.search('比亚迪')['candidates']})
            net.assert_not_called()
            self.assertFalse(search._default.queries)

    def test_private_tails_cannot_become_suggestions_even_with_model_hints(self):
        from huohuo.data_plane import create_data_plane
        from huohuo.data_plane.providers.directory import DirectoryProvider
        registry, gateway, _ = create_data_plane(self.core.store)
        registry.register(DirectoryProvider())
        self.entities.directory_gateway = gateway
        self.enterContext(patch.object(gateway.limiter, 'acquire', return_value=True))
        for text, hints, expected in [
            ('帮我分析贵州茅台，持仓市值 123456', ['贵州茅台','123456'], ['贵州茅台']),
            ('帮我分析一下我的持仓股票中国铀业、睿智医药，年底买房首付',
             ['中国铀业','睿智医药','年底买房首付'], ['中国铀业','睿智医药']),
            ('分析股票中国铀业、睿智医药，老张推荐重仓', ['老张推荐重仓'], ['中国铀业','睿智医药']),
            ('帮我查 002594，备注：私房钱，卡号 622202', ['002594','卡号','622202'], ['002594']),
            ('帮我分析我的股票002594，备注：私房钱，卡号 622202', ['002594','622202'], ['002594']),
            ('查询影石创新，备注：回家过年，备用金，123456', ['影石创新','备用金','123456'], ['影石创新']),
        ]:
            for supplied in (None, hints, [text]):
                with self.subTest(query=text, hints=supplied), patch('requests.get') as net:
                    search.reset_cache()
                    net.side_effect = lambda url,params,timeout,**kw:self.suggest(url,params=params,timeout=timeout)
                    result = self.resolve(text,supplied)
                    self.assertCountEqual([c.kwargs['params']['q'] for c in net.call_args_list],expected)
                    for s in result['discussion_subjects']:
                        self.assertNotIn(s['raw_text'], set(hints)-set(expected))

    def test_exact_market_selection_applies_to_candidates_and_ignores_qualifiers(self):
        from huohuo.research_entities.research_scope import research_scope
        for scope,text,ids in [
            ('BSE','只看北交所，帮我分析中国铀业、睿智医药、贝特瑞',['SEC:CN:A:920185']),
            ('SSE+SZSE','只看沪深，不看北交所，帮我分析中国铀业、睿智医药、贝特瑞',
             ['SEC:CN:A:001280','SEC:CN:A:300149']),
            ('SSE+SZSE+HKEX','帮我分析中国铀业、睿智医药，不看北交所',['SEC:CN:A:001280','SEC:CN:A:300149']),
            ('SZSE','只看深交所，分析中国铀业、影石创新',['SEC:CN:A:001280']),
        ]:
            with self.subTest(text=text), research_scope(scope):
                snap=self.resolve(text)
                self.assertTrue(snap.get('explicit_stock_list'))
                self.assertEqual([s['primary_entity_id'] for s in snap['discussion_subjects'] if s.get('primary_entity_id')],ids)
                self.assertFalse(any('看' in s['raw_text'] for s in snap['discussion_subjects']))

    def test_five_and_seven_names_and_source_offsets(self):
        for query, names in [('分析我的持仓：' + '、'.join(FIVE), FIVE), (QUERY, SEVEN),
                             (QUERY.replace('一下', '一下我的持仓：'), SEVEN),
                             ('看看和而泰、长和、贝特瑞和腾讯控股', ['和而泰', '长和', '贝特瑞', '腾讯控股'])]:
            with self.subTest(query=query):
                snap = self.resolve(query, [names[0]])
                self.assertTrue(snap.get('explicit_stock_list'))
                subjects = snap['discussion_subjects']
                self.assertEqual([s['raw_text'] for s in subjects], names)
                for m in snap['mentions']:
                    self.assertEqual(query[m['start_offset']:m['end_offset']], m['raw_text'])
                self.assertTrue(all(s['primary_entity_id'] for s in subjects))
                if names == SEVEN:
                    self.assertEqual([snap['entity_details'][s['primary_entity_id']]['instrument_key']
                                      for s in subjects], ['SZSE:001280', 'SZSE:300149', 'SSE:688775',
                                                          'SSE:688322', 'SSE:688825', 'BSE:920185', 'HKEX:00700'])

    def test_mixed_separator_accepts_only_verified_final_name_without_suggesting_it(self):
        for tail in ('影石创新','影石创新的财报对比','年底买房首付'):
            with self.subTest(tail=tail), patch('requests.get',side_effect=self.suggest) as net:
                search.reset_cache()
                result=self.resolve('帮我分析中国铀业、睿智医药，'+tail)
                self.assertCountEqual([c.kwargs['params']['q'] for c in net.call_args_list], FIVE[:2])
                count=3 if tail.startswith('影石创新') else 2
                self.assertEqual([s['raw_text'] for s in result['discussion_subjects']], FIVE[:count])

    def test_mixed_codes_preserve_market_order_and_only_reask_missing(self):
        query = '帮我看下影石创新、00700、1211.HK、920185.BJ、300149，最近有什么变化？'
        snap = self.resolve(query)
        subjects = snap['discussion_subjects']
        self.assertEqual([s['raw_text'] for s in subjects], ['影石创新', '00700', '1211.HK', '920185.BJ', '300149'])
        self.assertEqual([snap['entity_details'][s['primary_entity_id']]['instrument_key'] for s in subjects],
                         ['SSE:688775', 'HKEX:00700', 'HKEX:01211', 'BSE:920185', 'SZSE:300149'])
        saved = self.submit(snap, {s['subject_id']: s['primary_entity_id'] for s in subjects})
        self.assertEqual(len(saved['confirmations']), 5)
        for receipt in saved['confirmations'][1:4]:
            self.assertEqual(receipt['operations'], [])
            self.assertNotIn('execution_entity_id', receipt)
            with self.assertRaises(Invalid):
                self.entities.validate('alice', 'chat', receipt['confirmation_id'], receipt['entity_id'], 'quote_snapshot')
            with self.assertRaisesRegex(Invalid,'仅|市场'):
                ResearchToolBridge(self.repo,self.entities).run('alice','chat','scope-'+receipt['entity_id'],
                    'financials_lookup',{'confirmation_id':receipt['confirmation_id']})
        for value in [('BSE', '920185'), ('HKEX', '00700')]:
            with self.assertRaises(ValueError):
                scope({'entity_id': 'SEC:CN:A:' + value[1], 'exchange': value[0], 'operation': 'quote_snapshot'})
        refreshed = self.entities.snapshot(*self.args(snap))
        self.assertTrue(all(s.get('confirmation') for s in refreshed['discussion_subjects']))
        self.assertEqual(self.core.investment.read('alice')['version'], 0)
        self.assertEqual(self.core.list('alice')['items'], [])

    def test_names_with_codes_english_and_time_qualifier_keep_original_spans(self):
        for query, expected in [
            ('研究股票中国铀业（001280）、影石创新（688775）、腾讯控股（00700）', ['001280','688775','00700']),
            ('看看股票睿智医药、影石创新、00700最近一周怎么样？', ['300149','688775','00700']),
            ('帮我分析影石创新、奥比中光，最近 5 个交易日有什么变化？', ['688775','688322']),
            ('看看我的持仓：中国铀业、影石创新，最近5个交易日走势怎么样？', ['001280','688775']),
            ('看看北交所股票835185.BJ、830799.BJ', ['920185','920799']),
            ('帮我看看股票TENCENT、BYD COMPANY-R、影石创新', ['00700','81211','688775']),
        ]:
            with self.subTest(query=query):
                snap = self.resolve(query)
                self.assertTrue(snap.get('explicit_stock_list'))
                self.assertEqual([s['primary_entity_id'].split(':')[-1] for s in snap['discussion_subjects']],expected)
                for m in snap['mentions']:
                    self.assertEqual(query[m['start_offset']:m['end_offset']],m['raw_text'])
        snap = self.resolve('研究股票中国铀业 300149、影石创新、920185.BJ')
        conflict, star, bse = snap['discussion_subjects']
        self.assertEqual(conflict['merge_reason'],'name_code_conflict')
        self.assertEqual([s['primary_entity_id'] for s in (star,bse)], ['SEC:CN:A:688775','SEC:CN:A:920185'])
        both = self.resolve('帮我看看股票TENCENT、BYD COMPANY')['discussion_subjects'][-1]
        self.assertIsNone(both['primary_entity_id'])
        self.assertEqual({row['entity_id'] for row in both['candidates']},{'SEC:HK:01211','SEC:HK:81211'})

    def test_freeform_research_clause_never_becomes_a_stock_or_suppresses_the_list(self):
        cases = [
            ('帮我分析股票影石创新、00700、1211.HK，重点看 2026 年第三季度的财报',
             ['影石创新', '00700', '1211.HK'], ['688775', '00700', '01211']),
            ('帮我看看这几只股票：影石创新、贝特瑞、腾讯控股，和去年 Q3 对比一下',
             ['影石创新', '贝特瑞', '腾讯控股'], ['688775', '920185', '00700']),
            ('帮我看一下影石创新、奥比中光、00700，最近 5 天内有回购吗？',
             ['影石创新', '奥比中光', '00700'], ['688775', '688322', '00700']),
            ('帮我看看影石创新、00700、920185.BJ，分别说明原因',
             ['影石创新', '00700', '920185.BJ'], ['688775', '00700', '920185']),
            ('帮我看看影石创新、920185.BJ，最新财报的营收和利润怎么样？',
             ['影石创新', '920185.BJ'], ['688775', '920185']),
            ('分析股票影石创新、00700、920185.BJ，按 Q1/Q2 报告逐条列出依据',
             ['影石创新', '00700', '920185.BJ'], ['688775', '00700', '920185']),
        ]
        for q, fragments, codes in cases:
            with self.subTest(query=q), patch.object(search,'search',wraps=search.search) as lookups:
                snap=self.resolve(q)
                self.assertTrue(snap.get('explicit_stock_list'))
                subjects=snap['discussion_subjects']
                self.assertEqual([s['raw_text'] for s in subjects],fragments)
                self.assertEqual([s['primary_entity_id'].split(':')[-1] for s in subjects],codes)
                self.assertCountEqual([c.args[0] for c in lookups.call_args_list],
                                      [c if '.' in f else f for f,c in zip(fragments,codes)])

    def test_exact_listing_precedes_conjunction(self):
        with patch('test_batch_stock_confirmation.MAINLAND', [
            *MAINLAND, ('sz','000812','合成和平发展','GP-A'), ('sz','300532','今天国际','GP-A')
        ]):
            snap = self.resolve('看看股票影石创新、合成和平发展、长和、今天国际，最近有什么变化？')
        self.assertEqual([m['raw_text'] for m in snap['mentions']],['影石创新','合成和平发展','长和','今天国际'])

    def test_wrong_exchange_price_and_old_history_cannot_override_identity(self):
        from huohuo.market.quotes import parse_eastmoney
        from huohuo.data_plane.providers.common import normalize_ohlcv_records
        for old,new in [('835185','920185'),('830799','920799')]:
            with self.subTest(stock=new):
                self.assertIsNone(parse_eastmoney({'f12':new,'f13':0,'f2':11}))
                self.assertEqual(search.search(old)['candidates'][0]['instrument_key'],'BSE:'+new)
                window = dict(start_date='2025-09-25',end_date='2025-10-15')
                wrong = [{'date':'2020-04-29','close':12,'code':old}]
                self.assertEqual(normalize_ohlcv_records(wrong,**window),[])
                accepted = normalize_ohlcv_records(wrong + [{'date':d,'code':new,'close':10}
                    for d in ('2025-10-09','2025-09-30')],**window)
                self.assertEqual([row['date'] for row in accepted],['2025-09-30','2025-10-09'])

    def test_identity_conflict_invalidates_current_receipt_before_read_or_reuse(self):
        snap = self.resolve(QUERY)
        first,second = snap['discussion_subjects'][:2]
        saved = self.submit(snap,{s['subject_id']:s['primary_entity_id'] for s in (first,second)})
        receipt,still_good = saved['confirmations']
        cached = search.cached_name
        def changed(code, **kwargs):
            if code == '001280':
                return {'identity_version':'new-market-mapping'}
            return cached(code,**kwargs)
        with patch('huohuo.research_entities.confirmation_state.cached_name',side_effect=changed):
            self.assertEqual(self.entities.current('alice','chat'),[still_good])
            with self.assertRaises(Invalid):
                self.entities.validate('alice','chat',receipt['confirmation_id'],receipt['entity_id'])
            refreshed = self.entities.snapshot(*self.args(snap))
            self.assertFalse(refreshed['discussion_subjects'][0].get('confirmation'))
            self.assertEqual(refreshed['discussion_subjects'][1]['confirmation'],still_good)

    def test_ambiguous_eighth_does_not_lose_confirmations(self):
        snap = self.resolve(QUERY)
        choices = {s['subject_id']: s['primary_entity_id'] for s in snap['discussion_subjects']}
        self.assertEqual(len(choices), 7)
        self.submit(snap, choices)
        updated = self.resolve(QUERY.replace('，最近', '、平安，最近'))
        subjects = updated['discussion_subjects']
        self.assertEqual(len(subjects), 8)
        self.assertEqual([s['raw_text'] for s in subjects if not s.get('confirmation')], ['平安'])
        self.assertGreaterEqual(len(subjects[-1]['candidates']), 2)

    def test_long_name_before_short_name_never_invents_an_overlapping_mention(self):
        for names in [('比亚迪电子','比亚迪'),('比亚迪','比亚迪电子')]:
            query='帮我看一下'+'、'.join(names)+'，最近有什么变化？'
            snap=self.resolve(query)
            self.assertEqual([s['raw_text'] for s in snap['discussion_subjects']],list(names))
            self.assertEqual([m['start_offset'] for m in snap['mentions']],[5,6+len(names[0])])
            by_name={s['raw_text']:s for s in snap['discussion_subjects']}
            self.assertEqual(by_name['比亚迪电子']['primary_entity_id'],'SEC:HK:00285')
            self.assertEqual({c['entity_id'] for c in by_name['比亚迪']['candidates']},
                             {'SEC:CN:A:002594','SEC:HK:01211'})

    def test_market_prefix_code_suffix_and_single_with_a_comma(self):
        for query,expected in [
            ('帮我看一下这几只港股：00700、1211.HK，最近有什么变化？',['00700','01211']),
            ('帮我看看北交所股票：万达轴承、贝特瑞、锦波生物',['920002','920185','920982']),
            ('帮我看一下比亚迪股份-R、01211，最近有什么变化？',['81211','01211']),
            ('帮我看一下影石创新、00700、1211.HK 这三只股票',['688775','00700','01211']),
            ('帮我看一下影石创新，最近有什么变化？',['688775']),
            ('帮我看一下00700，最近有什么变化？',['00700']),
            ('帮我看一下影石创新、长和和而泰、贝特瑞和腾讯控股，最近有什么变化？',
             ['688775','00001','002402','920185','00700']),
        ]:
            with self.subTest(query=query):
                snap=self.resolve(query)
                self.assertTrue(snap.get('explicit_stock_list'))
                self.assertEqual([s['primary_entity_id'].split(':')[-1] for s in snap['discussion_subjects']],expected)
                self.assertEqual(len(snap['mentions']),len(expected))
        with patch('test_batch_stock_confirmation.MAINLAND', [*MAINLAND, ('sz','000002','万科A','GP-A'),
                   ('sz','000725','京东方A','GP-A'),('sz','000100','TCL科技','GP-A')]):
            snap=self.resolve('分析股票万科A、京东方A、TCL科技')
        self.assertEqual([s['primary_entity_id'].split(':')[-1] for s in snap['discussion_subjects']],
                         ['000002','000725','000100'])

    def test_no_matching_name_is_not_a_network_error(self):
        found=search.search('未知样本')
        self.assertEqual((found['status'],found['coverage']),('unresolved','partial'))
        snap=self.resolve('分析股票万达轴承、未知样本、影石创新')
        self.assertEqual(snap['discussion_subjects'][1]['lookup_status'],'unresolved')
        bridge=ResearchToolBridge(self.repo,self.entities)
        result=bridge.run('alice','chat','partial','security_lookup',{'name':'未知样本'})
        self.assertEqual(result['status'],'ok')
        self.assertEqual(result['data']['lookup_status'],'unresolved')
        self.assertFalse(result['data']['candidates'])
        self.assertTrue(result['data']['requires_confirmation'])
        self.assertIn('代码',result['warnings'][0])
        self.assertFalse(self.entities.current('alice','chat'))

    def test_empty_directory_does_not_reintroduce_bundled_security(self):
        bridge=ResearchToolBridge(self.repo,self.entities)
        empty={'status':'empty','candidates':[],'source':{'provider':'fixture'}}
        with patch('huohuo.research_entities.tool_bridge.search_securities', return_value=empty):
            result=bridge.run('alice','chat','empty','security_lookup',{'code':'000001'})
        self.assertEqual(result['status'],'empty')
        self.assertNotIn('entity',result['data'])

    def test_later_conflict_prevents_confirming_an_old_directory_binding(self):
        snap=self.resolve('看看股票中国铀业、影石创新')
        first,last=snap['discussion_subjects']
        for row in search._name_records.values():
            if row['code']=='001280':
                row['attributes']['identity_status']='conflict'
                row['usable_for_confirmation']=False
        saved=self.submit(snap,{s['subject_id']:s['primary_entity_id'] for s in (first,last)})
        self.assertEqual([c['entity_id'] for c in saved['confirmations']],['SEC:CN:A:688775'])
        self.assertEqual(saved['unresolved'][0]['reason'],'stale')

    def test_conflicting_name_and_code_reselection_revokes_the_previous_answer(self):
        snap=self.resolve('看看股票 平安银行 601318',['平安银行','601318'])
        subject,=snap['discussion_subjects']
        self.assertEqual(subject['merge_reason'],'name_code_conflict')
        key=subject['subject_id']
        first={key:'SEC:CN:A:000001'}
        a=self.submit(snap,first,'choose-name')['confirmations'][0]
        b=self.submit(snap,{key:'SEC:CN:A:601318'},'choose-code',expected_versions={key:a['confirmation_id']})
        self.assertEqual([r['entity_id'] for r in b['confirmations']],['SEC:CN:A:601318'])
        self.assertEqual(self.submit(snap,first,'choose-name'),b)
        self.assertEqual(self.entities.current('alice','chat'),b['confirmations'])
        with self.assertRaises(Invalid):
            self.entities.validate('alice','chat',a['confirmation_id'],a['entity_id'])

    def test_overseas_daily_tool_requires_the_exact_hong_kong_counter(self):
        from datetime import date
        from unittest.mock import Mock
        from huohuo.research_entities.toolbox.context import ToolContext
        from huohuo.research_entities.tool_contracts import validate_args
        provider = Mock(return_value=[{'date':date.today().isoformat(),'open':9,'close':10,'volume':123}])
        def fixture(repo):
            ctx=ToolContext(repo,akshare_module=object())
            ctx.call_akshare=provider
            return ctx
        bridge=ResearchToolBridge(self.repo,self.entities,context_factory=fixture)
        tool='overseas_quote_lookup'
        query={'market':'港股','code':'00700','days':10}
        with self.assertRaises(Invalid):
            bridge.run('alice','chat','bypass',tool,query)
        snap=self.resolve('帮我看看股票00700、影石创新、81211')
        choices={s['subject_id']:s['primary_entity_id'] for s in snap['discussion_subjects']}
        hk,sh,rmb=self.submit(snap,choices)['confirmations']
        args=dict(query,confirmation_id=hk['confirmation_id'])
        for session,params in [('chat',dict(args,code='01211')),('chat',dict(query,confirmation_id=sh['confirmation_id'])),
                               ('chat',dict(query,code='81211',confirmation_id=rmb['confirmation_id'])),('other',args)]:
            with self.subTest(params=params),self.assertRaises(Invalid):
                bridge.run('alice',session,'bad',tool,params)
        provider.assert_not_called()
        result=bridge.run('alice','chat','good',tool,args)
        self.assertEqual(result['status'],'ok',result.get('error'))
        self.assertEqual(result['data']['symbol'],'00700')
        self.assertEqual(result['data']['currency'],'HKD')
        self.assertEqual(provider.call_args.kwargs['symbol'],'00700')
        self.now+=3601
        for key in ('good','expired'):
            with self.assertRaises(Invalid):
                bridge.run('alice','chat',key,tool,args)
        provider.assert_called_once()
        self.assertEqual(validate_args(tool,{'market':'美股','code':'AAPL'})['code'],'AAPL')

    def test_named_portfolio_state_is_per_stock_and_read_only(self):
        service = self.core.investment
        query = '分析我的持仓：中国铀业、睿智医药、影石创新、无法核实'
        for code, name, qty in [('001280','中国铀业',200), ('300149','睿智医药',100), ('300149','睿智医药',0)]:
            preview = service.preview('alice', {'command':'holding', 'payload':{
                'ticker':code, 'name':name, 'quantity':qty, 'cost_price':12.34,
                'effective_at':'2025-01-02T10:00:00+08:00','reason':'fixture'}})
            service.commit('alice', {'preview_id':preview['preview_id'], 'request_key':preview['preview_id']})
        snap = self.resolve(query)
        states = [s['collection_status']['USER_PORTFOLIO'] for s in snap['discussion_subjects']]
        self.assertEqual(states, ['held', 'closed', 'not_recorded', 'unresolved'])
        self.assertNotIn('cost_price', json.dumps(snap))
        selected = {s['subject_id']:s['primary_entity_id'] for s in snap['discussion_subjects'] if s['primary_entity_id']}
        answer = self.submit(snap, selected)
        self.assertEqual(len(answer['confirmations']),3)
        self.assertEqual([s['collection_status']['USER_PORTFOLIO'] for s in answer['subject_states']],states)
        with patch.object(service,'read',side_effect=RuntimeError('private')):
            failed = self.resolve(query)
            self.assertEqual(failed['discussion_subjects'][0]['collection_status']['USER_PORTFOLIO'],'unavailable')
            self.assertNotIn('private',json.dumps(failed))
            self.assertTrue(failed['discussion_subjects'][0]['confirmation'])
        self.assertEqual(service.read('alice')['version'],3)

    def test_ambiguous_holding_status_follows_the_chosen_security(self):
        service=self.core.investment
        preview=service.preview('alice',{'command':'holding','payload':{
            'ticker':'000001','name':'平安银行','quantity':100,'cost_price':12.34,
            'effective_at':'2025-01-02T10:00:00+08:00','reason':'fixture'}})
        service.commit('alice',{'preview_id':preview['preview_id'],'request_key':preview['preview_id']})
        snap=self.resolve('分析我的持仓：平安、影石创新')
        first=snap['discussion_subjects'][0]
        self.assertNotIn('_candidate_collections',json.dumps(snap))
        self.assertEqual(first['collection_status']['USER_PORTFOLIO'],'unresolved')
        key=first['subject_id']
        saved=self.submit(snap,{key:'SEC:CN:A:000001'})
        self.assertEqual(saved['subject_states'][0]['collection_status']['USER_PORTFOLIO'],'held')
        view=self.entities.snapshot(*self.args(snap))
        self.assertNotIn('_candidate_collections',json.dumps(view))
        self.assertEqual(view['discussion_subjects'][0]['collection_status']['USER_PORTFOLIO'],'held')
        changed=self.submit(snap,{key:'SEC:CN:A:601318'},'change',
                            expected_versions={key:saved['confirmations'][0]['confirmation_id']})
        self.assertEqual(changed['subject_states'][0]['collection_status']['USER_PORTFOLIO'],'not_recorded')
        again=self.resolve('分析我的持仓：平安、影石创新')
        self.assertEqual(again['discussion_subjects'][0]['collection_status']['USER_PORTFOLIO'],'not_recorded')
        self.assertEqual(service.read('alice')['version'],1)

    def test_qualified_codes_counter_company_and_history(self):
        def top(keyword):
            result = search.search(keyword)
            self.assertEqual(result['status'], 'ok', keyword)
            return result['candidates'][0]
        counter = top('01211')
        for keyword in ['1211.HK', 'HK01211', '比亚迪股份']:
            self.assertEqual(top(keyword)['instrument_key'], 'HKEX:01211')
        self.assertEqual(top('012111')['kind'], 'fund')
        self.assertEqual(top('00700')['instrument_key'], 'HKEX:00700')
        self.assertEqual(top('腾讯控股')['code'], '00700')
        self.assertNotIn('007000', [r['code'] for r in search.search('00700')['candidates']])
        a, r, other = top('002594'), top('81211'), top('比亚迪电子')
        self.assertEqual({row['code'] for row in search.search('比亚迪')['candidates']} & {'002594','01211'}, {'002594','01211'})
        self.assertEqual(other['code'], '00285')
        self.assertEqual(a['attributes']['issuer_id'], counter['attributes']['issuer_id'])
        self.assertNotEqual(a['attributes']['issuer_id'], other['attributes']['issuer_id'])
        self.assertEqual(counter['attributes']['security_id'], r['attributes']['security_id'])
        self.assertNotEqual(counter['instrument_key'], r['instrument_key'])
        self.assertEqual([counter['attributes']['currency'], r['attributes']['currency']], ['HKD','CNY'])
        for keyword, code in [('835185','920185'), ('830799','920799'), ('锦波生物','920982'),
                              ('万达轴承','920002'), ('贝特瑞','920185')]:
            self.assertEqual(top(keyword)['instrument_key'], 'BSE:' + code)
        self.assertFalse(search.search('830002')['candidates'])
        self.assertFalse(search.search('920185.SZ')['candidates'])

    def test_failed_refresh_keeps_last_verified_directory_but_blocks_submission(self):
        first = search.search('00700', now=self.now)
        self.assertEqual(first['status'], 'ok')
        with patch.object(search, 'load_exchange_catalog', side_effect=TimeoutError):
            stale = search.search('00700', now=self.now + search.TTL + 1)
        self.assertEqual(stale['status'], 'stale')
        self.assertFalse(stale['usable_for_confirmation'])
        self.assertEqual(stale['candidates'][0]['code'], '00700')
        self.assertTrue(any(s.get('reason') and s.get('fetched_at') == self.now for s in stale['sources']))


class ExpiryTests(LocalCase):
    def setUp(self):
        super().setUp()
        self.rows = search._stamp(search._rows([{'code': r[1], 'name': r[2]} for r in MAINLAND[:3]]),
                                  {'provider':'fixture'}, self.now, self.now)
        self.rows[0]['expires_at'] = self.now + 1
        self.rows[1]['expires_at'] = self.now + 1
        self.entities = EntityConfirmation(self.repo, directory=lambda: {
            'schema_version': '2', 'rows': self.rows, 'status': 'ok', 'source': {}})

    def crossing(self):
        prior = self.resolve('中国铀业股票')
        item, = prior['discussion_subjects']
        self.submit(prior, {item['subject_id']: item['primary_entity_id']}, 'prior')
        self.rows[0]['expires_at'] = self.now + 3600
        snap = self.resolve('看看股票中国铀业、睿智医药、影石创新')
        a,b,c = snap['discussion_subjects']
        self.assertIsNotNone(a.get('confirmation'))
        self.now += 2
        return snap, {s['subject_id']: s['primary_entity_id'] for s in (b,c)}

    def test_one_old_receipt_and_one_candidate_expire_independently(self):
        snap, selected = self.crossing()
        self.assertGreater(snap['expires_at'], self.now)
        saved = self.submit(snap, selected)
        self.assertEqual([c['entity_id'] for c in saved['confirmations']], ['SEC:CN:A:688775'])
        self.assertEqual([s['raw_text'] for s in saved['unresolved']], ['中国铀业', '睿智医药'])
        self.assertEqual(saved, self.submit(snap, selected))
        view = self.entities.snapshot(*self.args(snap))
        self.assertEqual([bool(s.get('confirmation')) for s in view['discussion_subjects']], [False, False, True])
        self.assertFalse(any(m.get('confirmation') for m in view['mentions'][:2]))
        self.assertEqual(len(self.entities.current('alice', 'chat')), 1)

    def test_last_new_answer_expired_returns_the_remaining_confirmation(self):
        snap=self.resolve('看看股票睿智医药、影石创新')
        first,last=snap['discussion_subjects']
        saved=self.submit(snap,{last['subject_id']:last['primary_entity_id']},'still-valid')
        self.now+=2
        choices={first['subject_id']:first['primary_entity_id']}
        result=self.submit(snap,choices)
        self.assertEqual(result['confirmations'],saved['confirmations'])
        self.assertEqual([r['status'] for r in result['subject_states']], ['stale','confirmed'])
        self.assertEqual(self.submit(snap,choices),result)
        self.assertEqual(self.entities.current('alice','chat'),saved['confirmations'])
        with self.assertRaises(Invalid):
            self.submit(snap, {first['subject_id']:'SEC:CN:A:688775'},'forged')

    def test_all_listings_expired_in_a_valid_list_return_each_status_but_no_receipts(self):
        snap=self.resolve('看看股票中国铀业、睿智医药')
        choices={s['subject_id']:s['primary_entity_id'] for s in snap['discussion_subjects']}
        self.now+=2
        result=self.submit(snap,choices)
        self.assertEqual(result['confirmations'],[])
        self.assertEqual([s['status'] for s in result['subject_states']],['stale','stale'])
        self.assertFalse(self.entities.current('alice','chat'))
        self.assertEqual(result,self.submit(snap,choices))

    def test_forgery_invalidates_entire_batch_even_with_expired_items(self):
        snap, selected = self.crossing()
        with self.assertRaises(Invalid):
            self.submit(snap, {**selected, 'forged': 'SEC:CN:A:688775'})
        with self.assertRaises(Invalid):
            self.entities.confirm('alice','other',snap['snapshot_id'],snap['version'],selected,'bad')
        with self.assertRaises(Invalid):
            self.submit({**snap, 'version':'tampered'}, selected)
        self.assertFalse(self.entities.current('alice','chat'))
        self.now += 3600
        with self.assertRaises(Invalid):
            self.submit(snap, selected)

    def test_expired_reused_receipt_can_be_confirmed_again_on_a_fresh_candidate(self):
        snap, selected = self.crossing()
        self.submit(snap,selected)
        fresh=self.entities.snapshot(*self.args(snap))['discussion_subjects'][0]
        self.assertFalse(fresh.get('confirmation'))
        self.assertFalse(fresh.get('recheck_reason'))
        confirmed=self.submit(snap,{fresh['subject_id']:fresh['primary_entity_id']},'choose-again')
        self.assertEqual([r['entity_id'] for r in confirmed['confirmations']],['SEC:CN:A:001280','SEC:CN:A:688775'])
        self.assertEqual([s['raw_text'] for s in confirmed['unresolved']],['睿智医药'])

    def test_same_snapshot_replay_cannot_replace_new_choice(self):
        self.rows[:] = search._stamp(search._rows([dict(code=r[1], name=r[2], aliases=['平安'])
                                    for r in MAINLAND[-2:]]), {'provider':'fixture'}, self.now, self.now)
        snap = self.resolve('平安')
        group, = snap['discussion_subjects']
        key = group['subject_id']
        first, second = {key:'SEC:CN:A:000001'}, {key:'SEC:CN:A:601318'}
        a = self.submit(snap, first, 'first')
        with self.assertRaises(Invalid):
            self.submit(snap, second, 'first')
        with self.assertRaises(Invalid):
            self.submit(snap, second, 'unguarded')
        b = self.submit(snap, second, 'change', expected_versions={key: a['confirmations'][0]['confirmation_id']})
        self.core.store.close()
        self.core = Mandates(self.repo, 'batch')
        self.addCleanup(self.core.store.close)
        self.entities = self.core.entities
        self.submit(snap, first, 'first')
        self.assertEqual(self.entities.current('alice', 'chat'), b['confirmations'])
        with self.assertRaises(Invalid):
            self.submit(snap, first, 'old', expected_versions={key: a['confirmations'][0]['confirmation_id']})
        self.assertEqual(self.entities.current('alice', 'chat'), b['confirmations'])
