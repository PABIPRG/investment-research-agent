"""盘前资料窗口、分页覆盖与来源回退回归；全部使用合成资料。"""
import unittest
from datetime import datetime, date
from unittest.mock import patch

from huohuo.market.brief_materials import brief_window, collect_pages, fetch_materials
from huohuo.market.news import item
from brief_source_fixture import core_sources

class Calendar:
    def is_trading_day(self, day):
        return day in {date(2026,10,30), date(2026,11,2), date(2026,11,3)}

def news(stamp, title='消息'):
    return item(title, title, 'https://example.org/'+stamp, stamp, '测试', provider='test', source_url='https://example.org')

def inline_materials(jobs, reader, **kwargs):
    for key, request in jobs:
        try:
            yield key, reader(request)
        except TimeoutError:
            yield key, {'source_error': 'timeout'}


class CoverageTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch('huohuo.market.brief_materials.run_sources', side_effect=inline_materials))

    def test_window_uses_previous_trading_close_across_weekend(self):
        w=brief_window('pre', Calendar(), datetime.fromisoformat('2026-11-02T09:15:00+08:00'))
        self.assertEqual(w['start'], '2026-10-30T15:00:00+08:00')
        self.assertEqual(w['end'], '2026-11-02T09:15:00+08:00')

    def test_long_holiday_uses_calendar_instead_of_a_fixed_lookback(self):
        class HolidayCalendar:
            def is_trading_day(self, day):
                return day in {date(2026, 9, 30), date(2026, 10, 9)}
        cutoff = datetime.fromisoformat('2026-10-09T08:50:00+08:00')
        window = brief_window('pre', HolidayCalendar(), cutoff)
        self.assertEqual(window, {'start': '2026-09-30T15:00:00+08:00', 'end': cutoff.isoformat()})

    def test_late_pre_window_keeps_mainline_0915_cutoff(self):
        w=brief_window('pre',Calendar(),datetime.fromisoformat('2026-11-02T09:29:00+08:00'))
        self.assertEqual(w['end'],'2026-11-02T09:15:00+08:00')
        r=collect_pages(lambda page:[news('2026-11-02 09:20:00'),news('2026-11-02 09:14:00'),news('2026-10-30 14:59:00')],w)
        self.assertTrue(r['complete'])
        self.assertEqual([x['published_at'] for x in r['items']],[news('2026-11-02 09:14:00')['published_at']])

    def test_window_rejects_unknown_calendar_and_expired_pre(self):
        for cal, now in ((None,'2026-11-02T09:15:00+08:00'),(Calendar(),'2026-11-02T10:00:00+08:00')):
            with self.assertRaises(ValueError): brief_window('pre',cal,datetime.fromisoformat(now))

    def test_paging_filters_future_deduplicates_and_reaches_start(self):
        pages=[[news('2026-11-02 10:00:00'),news('2026-11-02 09:00:00')],
               [news('2026-11-02 09:00:00'),news('2026-10-30 14:59:00')]]
        r=collect_pages(lambda page: pages[page-1], self.window(), max_pages=3)
        self.assertTrue(r['complete'])
        self.assertEqual(len(r['items']),1)

    def window(self):
        return brief_window('pre',Calendar(),datetime.fromisoformat('2026-11-02T09:15:00+08:00'))

    def test_page_cap_unknown_time_and_repeated_page_are_not_complete(self):
        for fetch in (lambda page:[news('2026-11-02 09:00:00')],lambda page:[news('unknown')]):
            r=collect_pages(fetch,self.window(),max_pages=2)
            self.assertFalse(r['complete'])
        self.assertTrue(collect_pages(lambda page:[],self.window())['complete'])

    def test_ready_page_or_rows_survive_a_later_timeout_or_unknown_time(self):
        available = news('2026-11-02 09:00:00')
        def fetch(page):
            if page == 1:
                return [available]
            raise TimeoutError()
        timed_out = collect_pages(fetch, self.window())
        self.assertEqual((timed_out['items'], timed_out['complete'], timed_out['reason']),
                         ([available], False, 'timeout'))
        uneven = collect_pages(lambda _: [news('unknown'), available], self.window())
        self.assertEqual((uneven['items'], uneven['complete'], uneven['reason']),
                         ([available], False, 'time_unknown'))

    def test_missing_announcement_source_is_visible_and_not_empty_success(self):
        with patch('huohuo.market.brief_materials.collect_pages',return_value={'items':[],'complete':True,'pages':1,'reason':'exhausted'}), patch('huohuo.market.brief_materials.fetch_announcements',side_effect=TimeoutError):
            r=fetch_materials(['600879'],self.window())
        self.assertFalse(r['complete'])
        self.assertTrue(any(s['kind']=='announcements' and s['status']=='unavailable' for s in r['data']['sources']))

    def test_boundary_day_announcement_is_only_a_candidate(self):
        candidate = dict(news('2026-11-02 00:00:00', '正式公告'), time_precision='date',
                         window_membership='unknown')
        with patch('huohuo.market.brief_materials.collect_pages', return_value={
                'items': [], 'complete': True, 'pages': 1, 'reason': 'exhausted'}), patch(
                'huohuo.market.brief_materials.fetch_announcements', return_value=[candidate]):
            result = fetch_materials(['600879'], self.window())
        self.assertEqual(result['data']['items'], [])
        self.assertEqual(result['data']['candidates'][0]['title'], '正式公告')
        self.assertFalse(result['complete'])

    def test_output_cap_and_excerpt_truncation_are_explicit(self):
        for count,complete in ((850,True),(1001,False)):
            rows=[news('2026-11-02 09:00:00','消息'+str(i)) for i in range(count)]
            for row in rows: row['content']='a'*501
            with patch('huohuo.market.brief_materials.collect_pages',return_value={'items':rows,'complete':True,'pages':1,'reason':'reached_start'}), patch('huohuo.market.brief_materials.fetch_announcements',return_value=[]):
                result=fetch_materials([],self.window())
            self.assertEqual(result['complete'],complete)
            self.assertEqual(len(result['data']['items']),min(count,1000))
            excerpt=next(r for r in result['data']['items'] if r['content_truncated'])
            self.assertEqual(len(excerpt['content']),500)
            self.assertTrue(excerpt['content_truncated'])

class SourceIntegrationTests(unittest.TestCase):
    def setUp(self):
        # Mainline now tries one batch before per-security fallback; never reach public sources in tests.
        patcher = patch('huohuo.market.quotes.baostock_many', return_value={})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_composed_brief_passes_domain_basis_with_auditable_window(self):
        from test_market_brief_basis import daily_close_fixture
        from huohuo.market.provider import dispatch
        from huohuo.market.service import MarketData
        from huohuo.research_partner.market_sources import collect_market
        fixed=datetime.fromisoformat('2026-11-02T09:15:00+08:00')
        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls.fromisoformat(fixed.isoformat())
        raw=daily_close_fixture(reference='2026-10-30')
        q=raw['data']['quotes']
        q['data']['items'][0]['code']='600879'
        q['data']['requested_codes']=['600879']
        def quotes(codes,indices=False,**kwargs): return raw['data']['indices'] if indices else q
        page=[news('2026-11-02 09:00:00'),news('2026-10-30 14:59:00')]
        market=MarketData(dispatch,calendar=Calendar(),now=lambda:fixed.isoformat())
        self.enterContext(patch('huohuo.market.brief_materials.sina_stock', return_value=page))
        self.enterContext(patch('huohuo.market.brief_materials.run_sources', side_effect=inline_materials))
        self.enterContext(patch('huohuo.market.provider.run_sources', side_effect=core_sources))
        with patch('huohuo.market.provider.fetch_quotes',side_effect=quotes), patch('huohuo.market.provider._pre_close',side_effect=lambda section,*args,**kw:section), patch('huohuo.market.brief_materials.sina',return_value=page), patch('huohuo.market.brief_materials.cls',return_value=page), patch('huohuo.market.brief_materials.directed',return_value=page), patch('huohuo.market.brief_materials.fetch_announcements',return_value=[]), patch('huohuo.market.brief_basis.datetime',FixedDateTime):
            doc=collect_market({'entity_id':'SEC:CN:A:600879','exchange':'SSE','operation':'market_brief','period':'pre'},market,Calendar())
        self.assertEqual(doc['status'],'ok')
        self.assertEqual(doc['basis']['reference_date'],'2026-10-30')
        self.assertEqual(doc['values']['news']['data']['window']['end'],fixed.isoformat())
        self.assertEqual({r['kind'] for r in doc['values']['news']['data']['sources']},{'market_news','company_news','announcements'})
        # 同一资料经正式执行/证据入口落盘，再用独立 Repository 回查，而非只验内存包。
        from huohuo.execution import Repository
        from pathlib import Path
        import tempfile
        scope={'entity_id':'SEC:CN:A:600879','exchange':'SSE','operation':'market_brief','period':'pre'}
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'research.sqlite'
            repo=Repository(path,clock=lambda:fixed.timestamp())
            execution=repo.create('alice','window-evidence',scope,'合成盘前资料覆盖')
            job=repo.claim('synthetic')
            evidence=repo.save_evidence(job['attempt_id'],job['lease_token'],doc)
            repo.finish(job['attempt_id'],job['lease_token'],{'status':'succeeded','execution_id':execution['execution_id'],
                'scope':scope,'summary':'合成盘前资料，非真实研究','evidence_ids':[evidence['evidence_id']]})
            reopened=Repository(path,clock=lambda:fixed.timestamp())
            result=reopened.get('alice',execution['execution_id'])
            self.assertEqual(result['status'],'succeeded')
            saved=reopened.evidence('alice',execution['execution_id'])[0]
            self.assertEqual(saved['values']['news']['data']['window']['end'],fixed.isoformat())
            self.assertEqual({x['kind'] for x in saved['values']['news']['data']['sources']},{'market_news','company_news','announcements'})

    def test_late_pre_basis_accepts_0915_window_and_rejects_later_material(self):
        from test_market_brief_basis import daily_close_fixture
        from huohuo.market.brief_basis import validate_brief_basis
        from unittest.mock import patch
        fixed=datetime.fromisoformat('2026-11-02T09:29:00+08:00')
        class FixedDateTime(datetime):
            @classmethod
            def now(cls,tz=None): return cls.fromisoformat(fixed.isoformat())
        raw=daily_close_fixture(reference='2026-10-30')
        raw['data']['news']['data'].update(coverage_version=1,window=brief_window('pre',Calendar(),fixed))
        with patch('huohuo.market.brief_basis.datetime',FixedDateTime):
            self.assertEqual(validate_brief_basis(raw,'pre',Calendar())['status'],'ok')
            raw['data']['news']['data']['window']['end']=fixed.isoformat()
            self.assertEqual(validate_brief_basis(raw,'pre',Calendar())['status'],'unavailable')

    def test_bad_news_window_excludes_its_headlines_without_losing_verified_closes(self):
        from test_market_brief_basis import daily_close_fixture
        from huohuo.market.brief_basis import validate_brief_basis
        from huohuo.market.service import MarketData
        fixed = datetime.fromisoformat('2026-11-02T09:29:00+08:00')
        bad = daily_close_fixture(reference='2026-10-30')
        bad['data']['quotes']['data']['items'][0]['code'] = '600879'
        bad['data']['quotes']['data']['requested_codes'] = ['600879']
        news_section = bad['data']['news']
        candidate = news('2026-11-02 09:23:00', '晚于盘前窗口')
        news_section['data'].update(coverage_version=1, window=brief_window('pre', Calendar(), fixed), items=[candidate])
        bad['data'].update(brief_schema_version=2, directed_news={'600879': news_section})
        market = MarketData(lambda _: bad, calendar=Calendar(), now=fixed.isoformat)
        result = market.query({'operation': 'brief', 'codes': ['600879'], 'period': 'pre'})
        self.assertFalse(result['complete'])
        self.assertEqual(result['data']['news']['data']['failure_reason'], 'window_mismatch')
        self.assertEqual(result['data']['directed_news']['600879']['data']['items'], [])
        self.assertEqual(validate_brief_basis(result, 'pre', Calendar(), now=fixed)['status'], 'ok')
        result['data']['indices']['complete'] = False
        self.assertEqual(validate_brief_basis(result, 'pre', Calendar(), now=fixed)['status'], 'unavailable')

    def test_expired_window_blocks_provider_even_with_cache(self):
        from huohuo.market.service import MarketData
        from huohuo.market.contracts import envelope
        calls=[]
        now=['2026-11-02T09:15:00+08:00']
        market=MarketData(lambda req:calls.append(req) or envelope('test',{}),calendar=Calendar(),now=lambda:now[0])
        request={'operation':'brief','codes':['600879'],'period':'pre'}
        market.query(request)
        self.assertEqual(calls[0]['_window']['start'],'2026-10-30T15:00:00+08:00')
        now[0]='2026-11-02T09:30:00+08:00'
        self.assertEqual(market.query(request)['status'],'unavailable')
        self.assertEqual(len(calls),1)
        self.assertEqual(market.query(request, execution_at='2026-11-02T09:14:00+08:00')['status'], 'unavailable')
        self.assertEqual(len(calls), 1)

    def test_coverage_cutoff_alone_does_not_create_a_source_change(self):
        from huohuo.research_partner.market_sources import content_version
        import copy
        first={'values':{'news':{'data':{'window':{'start':'a','end':'b'},'items':[{'id':'one','title':'消息'}]}}}}
        later=copy.deepcopy(first)
        later['values']['news']['data']['window']['end']='c'
        self.assertEqual(content_version(first),content_version(later))
        later['values']['news']['data']['items'].append({'id':'two','title':'新消息'})
        self.assertNotEqual(content_version(first),content_version(later))

    def test_baostock_close_fallback_preserves_share_units_and_origin(self):
        from huohuo.market.quotes import daily_close
        from huohuo.market.contracts import CN
        from datetime import timedelta
        today=datetime.now(CN).date()
        bars=[{'date':(today-timedelta(days=2)).isoformat(),'close':10,'volume':100,'amount':1000},
              {'date':(today-timedelta(days=1)).isoformat(),'close':11,'volume':200,'amount':2200}]
        with patch('huohuo.market.quotes.read_json',side_effect=TimeoutError), patch('huohuo.market.quotes.baostock_daily',return_value=bars) as fetch:
            row=daily_close(['600879'])[0]
        fetch.assert_called_once_with('600879',20,indices=False,adjustment='3')
        self.assertEqual(row['source'],'baostock:daily')
        self.assertEqual(row['volume'],200)
        self.assertEqual(row['adjustment'],'unadjusted')

    def test_old_but_successful_daily_source_continues_fallback(self):
        from huohuo.market.quotes import _kline
        from huohuo.market.contracts import CN
        from datetime import timedelta
        today=datetime.now(CN).date()
        target=(today-timedelta(days=1)).isoformat()
        old=[{'day':(today-timedelta(days=3)).isoformat(),'close':'10','volume':'100'},
             {'day':(today-timedelta(days=2)).isoformat(),'close':'11','volume':'200'}]
        current=[{'date':(today-timedelta(days=2)).isoformat(),'close':11,'volume':200,'amount':2200},
                 {'date':target,'close':12,'volume':300,'amount':3600}]
        with patch('huohuo.market.quotes.read_json',side_effect=[TimeoutError(),old]), patch('huohuo.market.quotes.baostock_daily',return_value=current):
            rows=_kline('600879',False,reference_date=target)
        self.assertEqual(rows[-1]['source'],'baostock:daily')
        self.assertEqual(rows[-1]['date'],target)

    def test_baostock_index_is_not_same_code_stock(self):
        from test_market_baostock import sdk,row
        from huohuo.market.baostock_daily import read_sdk
        client=sdk([row()])
        read_sdk(client,'000001',20,indices=True,adjustment='3')
        self.assertEqual(client.query_history_k_data_plus.call_args.args[0],'sh.000001')
        self.assertEqual(client.query_history_k_data_plus.call_args.kwargs['adjustflag'],'3')

    def test_sina_close_fallback_records_sina_instead_of_eastmoney(self):
        from huohuo.market.quotes import daily_close
        from huohuo.market.contracts import CN
        from datetime import timedelta
        today=datetime.now(CN).date()
        bars=[{'day':(today-timedelta(days=2)).isoformat(),'close':'10','volume':'100'},
              {'day':(today-timedelta(days=1)).isoformat(),'close':'11','volume':'200'}]
        with patch('huohuo.market.quotes.read_json',side_effect=[TimeoutError(),bars]):
            result=daily_close(['600879'])[0]
        self.assertEqual(result['source'],'sina:kline')
        self.assertEqual(result['volume'],200)

if __name__=='__main__': unittest.main()
