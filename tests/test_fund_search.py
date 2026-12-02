import unittest
from types import SimpleNamespace
import pandas as pd
from unittest.mock import patch
from huohuo.research_entities.toolbox.handlers.fund_index import fund_lookup

class FundSearchTests(unittest.TestCase):
    def setUp(self):
        from huohuo.research_entities.security_search import reset_cache
        reset_cache();self.addCleanup(reset_cache)
    def test_name_filters_directory_and_metacharacters_are_literal(self):
        frame=pd.DataFrame([{'基金代码':'513130','基金简称':'合成恒生科技ETF'},{'基金代码':'510300','基金简称':'合成沪深300ETF'}])
        call=SimpleNamespace(params={'name':'恒生科技'},entities=[],ctx=SimpleNamespace(call_akshare=lambda name:frame),tool_id='fund_lookup')
        # 只替换结果封装，不替换被验证的筛选算法。
        with patch('huohuo.research_entities.security_search.load_fund_catalog',return_value=frame.to_dict('records')),patch('huohuo.research_entities.toolbox.handlers.fund_index.ok',side_effect=lambda call,**kw:kw),patch('huohuo.research_entities.toolbox.handlers.fund_index.empty',side_effect=lambda call,**kw:kw):
            result=fund_lookup(call);self.assertEqual([x['基金代码'] for x in result['records']],['513130'])
            call.params={'name':'['};self.assertIn('没有匹配',fund_lookup(call)['reason'])

    def test_structure_drives_exchange_research_and_nav_is_explicit_fallback(self):
        from datetime import date
        from huohuo.research_entities.toolbox.handlers.fund_index import fund_performance_lookup
        from huohuo.research_entities.models import EntityInstance
        from huohuo.research_entities.errors import SourceUnavailable
        entity=EntityInstance(entity_id='FUND:513180',entity_type_code='ENTITY_01_02',canonical_name='不含英文缩写的合成基金',identifiers={'fund_code':'513180','exchange':'SSE'},attributes={'fund_structure':'etf','currency':'CNY'})
        calls=[]
        def provider(name, **args):
            calls.append((name,args))
            if name=='fund_etf_hist_sina':raise SourceUnavailable('合成断连')
            return pd.DataFrame([{'净值日期':'2026-11-30','单位净值':1.2}])
        call=SimpleNamespace(params={'start_date':'20261123','end_date':'20261201'},entities=[entity],ctx=SimpleNamespace(call_akshare=provider,today=lambda:date(2026,12,1)),tool_id='fund_performance_lookup')
        with patch('huohuo.research_entities.toolbox.handlers.fund_index.ok',side_effect=lambda call,**kw:kw),patch('huohuo.research_entities.toolbox.handlers.fund_index.staleness_warning',return_value=None):
            result=fund_performance_lookup(call)
        self.assertEqual(next(x for x in calls if x[0].startswith('fund_')),('fund_etf_hist_sina',{'symbol':'sh513180'}))
        self.assertEqual(result['data']['price_type'],'fund_nav')
        self.assertEqual(result['data']['usage'],'research_only')
        self.assertIn('不能用于持仓估值',str(result['warnings']))
