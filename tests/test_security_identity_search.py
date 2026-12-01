"""Phase two regressions: identity belongs to the source, not the numeric prefix."""
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch
from huohuo.research_entities import security_search as search
from huohuo.research_entities.resolution import DirectoryRepository
from huohuo.research_entities.resolution import resolve
from huohuo.research_entities.confirmation import EntityConfirmation
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.contracts import Invalid


class TypedSearchTests(unittest.TestCase):
    def setUp(self):
        search.reset_cache()

    def test_etf_is_fund_never_company(self):
        for code, exchange in [('513180', 'SSE'), ('510300', 'SSE'), ('159915', 'SZSE')]:
            rows = search._rows([{'code': code, 'name': '合成ETF', 'kind': 'fund',
                                 'exchange': exchange, 'fund_structure': 'etf'}])
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['kind'], 'fund')
            self.assertEqual(rows[0]['instrument_key'], exchange + ':' + code)
            self.assertEqual(rows[0]['attributes']['underlying_asset_class'], 'unknown')
            repo = DirectoryRepository(rows)
            self.assertNotIn('CO:CN:A:' + code, repo.entities)
            self.assertNotIn('SEC:CN:A:' + code, repo.entities)
        untyped=DirectoryRepository([{'code':'513180','name':'未分类ETF'}])
        self.assertNotIn('CO:CN:A:513180',untyped.entities)

    def test_typed_stock_fund_index_collision_is_preserved(self):
        rows = search._rows([
            {'code': '000001', 'name': '平安银行', 'kind': 'stock', 'exchange': 'SZSE'},
            {'code': '000001', 'name': '合成基金', 'kind': 'fund'},
            {'code': '000001', 'name': '上证指数', 'kind': 'index', 'provider': 'SSE'},
        ])
        self.assertEqual({r['kind'] for r in rows}, {'stock', 'fund', 'index'})
        self.assertEqual(len({r['entity_id'] for r in rows}), 3)

    def test_named_index_can_have_non_numeric_code(self):
        rows = search._rows([{'code': 'HSTECH', 'name': '恒生科技指数',
                             'kind': 'index', 'provider': 'HSI'}])
        self.assertEqual(rows[0]['entity_id'], 'INDEX:HSI:HSTECH')
        self.assertIsNone(rows[0].get('instrument_key'))

    def test_partial_failure_keeps_independent_candidate(self):
        with patch.object(search, 'suggest', return_value=[{'code': '513180', 'name': '合成ETF',
                'kind': 'fund', 'exchange': 'SSE', 'fund_structure': 'etf'}]), \
             patch.object(search, 'load_fund_catalog', side_effect=TimeoutError()):
            result = search.search('513180', now=1000)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['coverage'], 'partial')
        self.assertTrue(result['candidates'][0]['usable_for_confirmation'])

    def test_cache_does_not_collapse_stock_and_index(self):
        with patch.object(search, 'suggest', return_value=[
                {'code': '000001', 'name': '平安银行', 'kind': 'stock', 'exchange': 'SZSE'},
                {'code': '000001', 'name': '上证指数', 'kind': 'index', 'provider': 'SSE'}]), \
             patch.object(search, 'load_fund_catalog', return_value=[]):
            first = search.search('000001', now=1000)
            second = search.search('000001', now=1001)
        self.assertEqual({r['entity_id'] for r in first['candidates']},
                         {r['entity_id'] for r in second['candidates']})
        self.assertGreaterEqual(len(second['candidates']), 2)
        self.assertEqual(search.cached_name('000001', now=1001)['kind'], 'stock')

    def test_numeric_code_alone_stays_ambiguous(self):
        result = resolve('000001', {'rows': search._rows([{'code':'000001','name':'平安银行'}]),
                                   'status':'ok','source':{}})
        self.assertIsNone(result['discussion_subjects'][0]['primary_entity_id'])
        self.assertIn('INDEX:SSE:000001', [r['entity_id'] for r in result['candidates']])

    def test_legacy_full_stock_catalog_name_projection_remains_read_only(self):
        search.search('600519',loader=lambda:[{'code':'600519','name':'茅台'},{'code':'000001','name':'平安银行'}],now=1000)
        self.assertEqual(search.cached_name('000001',now=1001)['name'],'平安银行')
        self.assertIsNone(search.cached_name('000001',entity_id='FUND:000001',now=1001))

    def test_non_equity_fund_and_active_etf_do_not_gain_inferred_qualifications(self):
        from huohuo.research_entities.security_identity import fund_attributes
        self.assertEqual(fund_attributes('债券型')['underlying_asset_class'],'bond')
        self.assertEqual(fund_attributes('QDII')['underlying_asset_class'],'unknown')
        active=search._rows([{'code':'513180','name':'合成主动股票ETF','kind':'fund',
            'exchange':'SSE','fund_structure':'etf','attributes':{'management_style':'active','underlying_asset_class':'equity'}}])[0]
        self.assertEqual(active['attributes']['management_style'],'active')
        self.assertNotIn('tracked_index',active['identifiers'])

    def test_conflicting_market_evidence_never_selects_first(self):
        with patch.object(search,'suggest',return_value=[{'code':'513180','name':'合成ETF','kind':'fund','exchange':market} for market in ('SSE','SZSE')]), \
             patch.object(search,'load_fund_catalog',return_value=[{'基金代码':'099999','基金简称':'无关基金'}]):
            result=search.search('513180',now=1000)
        self.assertEqual(result['status'],'unavailable')
        self.assertEqual(len(result['candidates']),2)
        self.assertTrue(all(not r['usable_for_confirmation'] for r in result['candidates']))

    def test_fund_classification_is_independent_and_shared(self):
        for code in ('513180','510300','159915'):
            search.reset_cache()
            with patch.object(search,'suggest',return_value=[{'code':code,'name':'合成ETF','kind':'fund',
                    'exchange':'SZSE' if code=='159915' else 'SSE','fund_structure':'etf'}]), \
                 patch.object(search,'load_fund_catalog',return_value=[{'基金代码':code,'基金简称':'合成基金全称',
                    '基金类型':'指数型-股票'}]):
                r=search.search(code,now=1000)
            self.assertEqual(len(r['candidates']),1)
            attrs=r['candidates'][0]['attributes']
            self.assertEqual(attrs['fund_structure'],'etf')
            self.assertEqual(attrs['underlying_asset_class'],'equity')
            self.assertEqual(attrs['exposure_scope'],'unknown')

    def test_all_public_sources_fail_is_not_empty(self):
        with patch.object(search,'suggest',side_effect=TimeoutError()), \
             patch.object(search,'load_catalog',side_effect=TimeoutError()), \
             patch.object(search,'load_fund_catalog',side_effect=TimeoutError()):
            r=search.search('不存在的候选',now=1000)
        self.assertEqual(r['status'],'unavailable')
        self.assertFalse(r['usable_for_confirmation'])

    def test_expired_fund_metadata_cannot_renew_from_new_suggestion(self):
        with patch.object(search,'load_fund_catalog',return_value=[{'基金代码':'513180','基金简称':'合成ETF','基金类型':'指数型-股票'}]):
            search.fund_catalog(now=100)
        with patch.object(search,'load_fund_catalog',side_effect=TimeoutError()), \
             patch.object(search,'suggest',return_value=[{'code':'513180','name':'合成ETF','kind':'fund',
                 'exchange':'SSE','fund_structure':'etf'}]):
            r=search.search('513180',now=4000)
        fresh=[x for x in r['candidates'] if x['usable_for_confirmation']]
        self.assertEqual(fresh[0]['attributes']['underlying_asset_class'],'unknown')


class CandidateConfirmationTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.now=1000
        self.repo=Repository(Path(self.tmp.name)/'test.sqlite',clock=lambda:self.now)
        self.core=Mandates(self.repo,'identity-loop');self.addCleanup(self.core.store.close)
        self.rows=search._stamp(search._rows([
            {'code':'513180','name':'合成恒生科技ETF','kind':'fund','exchange':'SSE','fund_structure':'etf'},
            {'code':'600519','name':'合成过期股票','kind':'stock','exchange':'SSE'}]),{'provider':'fixture'},900,self.now)
        self.rows[1].update(expires_at=999,usable_for_confirmation=False)
        self.entities=EntityConfirmation(self.repo,directory=lambda:{'rows':self.rows,'status':'ok','source':{},'schema_version':'2'})

    def test_partial_snapshot_checks_each_candidate_and_preserves_binding(self):
        snap=self.entities.resolve('alice','session','合成恒生科技ETF与合成过期股票')
        fund=next(s for s in snap['discussion_subjects'] if any(c['entity_id']=='FUND:513180' for c in s['candidates']))
        stale=next(s for s in snap['discussion_subjects'] if any(c['entity_id'].endswith(':600519') for c in s['candidates']))
        for user,session in [('bob','session'),('alice','other')]:
            with self.assertRaises(Invalid):
                self.entities.confirm(user,session,snap['snapshot_id'],snap['version'],{fund['subject_id']:'FUND:513180'},'native')
        with self.assertRaises(Invalid):
            self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],{stale['subject_id']:stale['candidates'][0]['entity_id']},'native')
        choices={fund['subject_id']:'FUND:513180'}
        first=self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],choices,'native')
        self.assertEqual(first,self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],choices,'native'))
        receipt=first['confirmations'][0]
        self.assertEqual(receipt['instrument_key'],'SSE:513180')
        self.assertEqual(receipt['execution_entity_id'],'FUND:CN:513180')
        self.assertEqual(receipt['identity_version'],self.rows[0]['identity_version'])
        self.assertEqual(receipt['expires_at'],4500)
        self.assertEqual(receipt['operations'],['quote_snapshot'])
        self.now=4501
        with self.assertRaises(Invalid):
            self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],choices,'late')

    def test_independent_candidate_expiry_does_not_expire_whole_snapshot(self):
        self.rows[0]['expires_at']=1010
        self.rows[1].update(expires_at=4500,usable_for_confirmation=True)
        snap=self.entities.resolve('alice','session','合成恒生科技ETF与合成过期股票')
        self.now=1011
        stock=next(s for s in snap['discussion_subjects'] if any(c['entity_id'].endswith(':600519') for c in s['candidates']))
        receipt=self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],
            {stock['subject_id']:stock['candidates'][0]['entity_id']},'native')
        self.assertTrue(receipt['confirmations'])

    def test_changed_binding_requires_new_native_confirmation(self):
        snap=self.entities.resolve('alice','session','513180')
        subject=snap['discussion_subjects'][0]
        self.entities.confirm('alice','session',snap['snapshot_id'],snap['version'],
            {subject['subject_id']:'FUND:513180'},'native')
        self.rows[0]['identity_version']='changed-provider-binding'
        again=self.entities.resolve('alice','session','513180')
        self.assertTrue(again['requires_confirmation'])
