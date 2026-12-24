"""Offline replay of an unavailable board, restart, and an unclassified ETF."""
from datetime import date
from types import SimpleNamespace
from unittest.mock import patch
from huohuo.data_plane import DataGateway
from huohuo.data_plane.providers.directory import DirectoryProvider
from huohuo.research_entities import security_search as search
from huohuo.research_entities.research_scope import research_scope
from huohuo.research_entities.models import EntityInstance
from huohuo.research_entities.toolbox.handlers import fund_index
from test_source_connections import SourceCase


class ResilienceTests(SourceCase):
    def setUp(self):
        super().setUp()
        self.reg.register(DirectoryProvider())
        self.gateway = DataGateway(self.reg)
        self.gateway.directory_root = self.path.parent
        self.enterContext(research_scope('SSE+SZSE', catalog_only=True))
        self.enterContext(patch.object(search, 'load_fund_catalog', return_value=[
            {'基金代码':'001280','基金简称':'同码基金'}]))
        self.suggest = self.enterContext(patch.object(search, 'suggest', side_effect=AssertionError))
        self.calls = []
        def load(board):
            self.calls.append(board)
            if board == 'sh': raise TimeoutError
            return [{'code':'688775','name':'影石创新'}] if board=='star' else [
                {'code':'001280','name':'中国铀业'}, {'code':'300149','name':'睿智医药'}]
        self.load = self.enterContext(patch.object(search, 'load_catalog', side_effect=load))

    def find(self, term):
        return search.search(term, gateway=self.gateway, principal='local', now=self.now)

    def test_target_only_and_partial_boards(self):
        self.assertEqual(self.find('688775')['status'], 'ok')
        self.assertEqual(self.calls,['star'])
        self.assertEqual(self.find('中国铀业')['coverage'], 'partial')
        self.assertEqual(self.find('300149')['candidates'][0]['name'],'睿智医药')
        self.assertEqual(self.find('600519')['status'],'unavailable')
        self.assertEqual(self.calls.count('sh'),1)
        self.suggest.assert_not_called()

    def test_persist_only_with_grant_and_recheck_after_restart(self):
        self.change('directory','retain',scope={'rights':{'retain':'allow'}})
        self.assertEqual(self.find('688775')['status'],'ok')
        self.gateway = DataGateway(self.reg)
        self.gateway.directory_root = self.path.parent
        self.load.side_effect = TimeoutError
        self.assertEqual(self.find('688775')['status'],'ok')
        self.assertEqual(self.calls,['star'])
        self.now += 3601
        old = self.find('688775')
        self.assertFalse(old['usable_for_confirmation'])
        self.assertEqual(old['status'],'stale')
        self.command('upstream','off',upstream='mainland',enabled=False,expected_revision=0)
        self.assertFalse(self.find('688775')['candidates'])

    def test_unknown_etf_uses_exact_sina_listing_before_history(self):
        entity=EntityInstance(entity_id='FUND:513180',entity_type_code='ENTITY_01_02',
            canonical_name='恒生科技ETF华夏',identifiers={'fund_code':'513180'},
            attributes={'fund_structure':'unknown','fund_type':'指数型-海外股票'})
        calls=[]
        def read(fn,**args):
            calls.append((fn,args))
            if fn=='fund_etf_category_sina':return [{'代码':'sh513180','名称':'恒生科技ETF华夏'}]
            if fn=='fund_etf_hist_sina':return [{'date':'2026-12-23','open':1,'close':2,'high':2,'low':1}]
            return [{'净值日期':'2026-12-23','单位净值':1}]
        call=SimpleNamespace(params={'start_date':'20261201','end_date':'20261224'},entities=[entity],
            ctx=SimpleNamespace(call_akshare=read,today=lambda:date(2026,12,24)),tool_id='fund_performance_lookup')
        with patch.object(fund_index,'ok',side_effect=lambda call,**kw:kw),patch.object(fund_index,'staleness_warning',return_value=None):
            result=fund_index.fund_performance_lookup(call)
        self.assertEqual(result['data']['price_type'],'exchange_ohlcv')
        self.assertEqual(calls[-1],('fund_etf_hist_sina',{'symbol':'sh513180'}))

    def test_disabled_retention_and_scheduling_are_independent(self):
        from huohuo.research_entities.board_directory import refresh
        self.assertFalse(refresh(self.gateway,'local',self.now))
        self.assertFalse(self.calls)
        self.find('688775')
        self.assertFalse(list(self.path.parent.glob('*.json')))
        self.change('directory','background',scope={'rights':{
            'scheduled':'allow','batch':'allow','retain':'allow'}})
        refresh(self.gateway,'local',self.now)
        self.assertCountEqual(self.calls,['star','sh','star','sz'])
        self.assertEqual(len(list(self.path.parent.glob('*.json'))),2)

    def test_saved_binding_rechecks_one_symbol_and_keeps_same_code_fund(self):
        from huohuo.research_entities.security_identity import normalize
        from huohuo.research_entities.resolution import directory, resolve
        row = {'code':'001280','exchange':'SZSE','name':'中国铀业'}
        binding = normalize([row])[0]
        self.gateway.directory_holdings = lambda owner,key: [('001280',binding)] if key=='001280' else []
        with patch('huohuo.data_plane.providers.issuer_directory.domestic_listing',return_value=row) as direct:
            with research_scope('primary'):
                result = self.find('001280')
                self.assertCountEqual([r['kind'] for r in result['candidates']],['fund','stock'])
                query='查股票001280近一个月的日K线行情'
                catalog=directory(query,['001280'],gateway=self.gateway,principal='local')
                subject=resolve(query,catalog,mention_texts=['001280'])['discussion_subjects'][0]
                self.assertEqual([c['entity_id'] for c in subject['candidates']],['SEC:CN:A:001280'])
            direct.assert_called_once_with('001280')
            self.assertFalse(self.calls)
            self.command('upstream','disable',upstream='mainland',enabled=False,expected_revision=0)
            self.assertFalse(self.find('001280')['candidates'])

    def test_fallback_only_downloads_fixed_public_list_and_honors_revocation(self):
        from huohuo.data_plane import CninfoProvider
        self.reg.register(CninfoProvider())
        rows={'stockList':[{'category':'A股','code':'600519','orgId':'abc','zwjc':'贵州茅台'}]}
        with patch('huohuo.data_plane.providers.issuer_directory._read',return_value=rows) as read:
            self.assertEqual(self.find('600519')['candidates'][0]['name'],'贵州茅台')
            self.assertEqual(self.find('600519')['status'],'ok')
            read.assert_called_once_with('https://www.cninfo.com.cn/new/data/szse_stock.json')
            self.command('upstream','off',upstream='cninfo',enabled=False,expected_revision=0)
            self.assertFalse(self.find('600519')['candidates'])
        self.assertEqual(self.calls,['sh'])

    def test_timeouts_do_not_trip_other_boards_or_repeat_failed_loads(self):
        self.assertIn('超时',self.find('600519')['guidance'])
        self.find('600000')
        self.assertEqual(self.calls,['sh'])
        for _ in range(2):
            self.now += 601
            self.find('600519')
        self.assertEqual(self.find('688775')['status'],'ok')
        self.now += 601
        self.assertIn('暂停请求',self.find('600519')['guidance'])
        self.assertEqual(self.calls.count('sh'),3)

    def test_rate_limit_is_not_reported_as_missing_symbol(self):
        from huohuo.data_plane.contracts import ProviderUnavailableError
        self.load.side_effect = ProviderUnavailableError('blocked',code='RATE_LIMITED')
        result = self.find('688775')
        self.assertEqual(result['status'],'unavailable')
        self.assertIn('限流',result['guidance'])
        self.find('688322')
        self.assertEqual(self.load.call_count,1)
