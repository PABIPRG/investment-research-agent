"""Regression for both disclosure entry points and bounded financial evidence."""
import json
import unittest
from datetime import datetime, timezone
from unittest.mock import Mock

from huohuo.data_plane import DataRequest, DataResponse
from huohuo.data_plane.providers.akshare import AkShareProvider
from huohuo.data_plane.providers.cninfo import CninfoProvider
from huohuo.research_entities.adapters.storage_memory import InMemoryEntityRepository
from huohuo.research_entities.toolbox.context import ToolContext
from huohuo.research_entities.toolbox.executor import ToolExecutor

SYMBOL = '300149'
WINDOW = {'start_date': '2026-10-01', 'end_date': '2026-12-19'}
TOOLS = ('announcement_search', 'announcement_document_lookup')


def notice(i):
    return {'证券代码': SYMBOL, '公告时间': f'2026-{10+i//28:02d}-{1+i%28:02d} 16:00:00',
            '公告标题': '更正' if i == 34 else '公告', '公告链接': f'https://example.test/a?announcementId={i}'}


class ResearchWindowTests(unittest.TestCase):
    def setUp(self):
        self.ctx = ToolContext(InMemoryEntityRepository(), akshare_module=object(),
                               now=lambda: datetime(2026, 12, 22, tzinfo=timezone.utc))
        self.ctx.data_plane_gateway = self.gateway = Mock()
        self.ctx.data_plane_principal = 'fixture'
        self.executor = ToolExecutor(self.ctx, audit=False, persist_evidence=False, use_cache=False)
        self.ctx.call_akshare = Mock(side_effect=AssertionError('must not bypass configured gateway'))

    def run_tool(self, tool, records, **kwargs):
        capability = 'financial_summary' if tool == 'financials_lookup' else 'announcements'
        self.gateway.fetch.return_value = DataResponse('akshare', 'L1', capability, records,
                                                      symbol=SYMBOL, raw_meta={})
        return self.executor.execute_tool(tool, params={'code': SYMBOL, **kwargs})

    def test_announcement_adapters_send_exact_window_and_market(self):
        for provider in (CninfoProvider, AkShareProvider):
            with self.subTest(provider=provider.__name__):
                mock = Mock(return_value={'records': [notice(1)]})
                provider(caller=mock).fetch(DataRequest('announcements', symbol=SYMBOL, **WINDOW), {})
                self.assertEqual(mock.call_args.args[0]['kwargs'],
                                 dict(symbol=SYMBOL, market='沪深京', start_date='20261001', end_date='20261219'))

    def test_gateway_and_providers_apply_the_same_non_default_days(self):
        from huohuo.data_plane.windows import check_response
        request=DataRequest('announcements', symbol=SYMBOL, end_date='2026-12-19',params={'days':730})
        old=dict(notice(1), 公告时间='2025-09-21')
        for provider in (CninfoProvider, AkShareProvider):
            mock=Mock(return_value={'records':[old]})
            result=provider(caller=mock).fetch(request,{})
            self.assertEqual(mock.call_args.args[0]['kwargs']['start_date'],'20241219')
            self.assertIsNone(check_response(result,request,result.provider_id))
            short=DataRequest('announcements',symbol=SYMBOL,end_date='2026-12-19',params={'days':30})
            result.records[0]=dict(notice(1),公告时间='2026-10-01')
            with self.assertRaises(ValueError):
                check_response(result,short,result.provider_id)

    def test_latest_after_filter_and_dedup_and_sort(self):
        valid = [notice(i) for i in range(35)]
        rows = valid[::2] + [valid[-1], dict(valid[-1], 证券代码='600519'),
                              dict(valid[-1], 公告时间='2023-01-01')] + valid[1::2]
        for tool in TOOLS:
            with self.subTest(tool=tool):
                result = self.run_tool(tool, rows, **WINDOW, limit=12)
                self.assertEqual(result.status, 'ok', result.error)
                self.assertEqual(self.gateway.fetch.call_args.args[0].end_date, WINDOW['end_date'])
                self.assertEqual([r['公告链接'] for r in result.data['records']],
                                 [r['公告链接'] for r in valid[::-1][:12]])
                self.assertTrue(result.warnings)

    def test_wrong_date_or_code_is_not_an_empty_window(self):
        for tool in TOOLS:
            with self.subTest(tool=tool):
                for invalid in [dict(notice(1), 公告时间='2023-01-01'), dict(notice(1), 证券代码='600519')]:
                    result = self.run_tool(tool, [invalid], **WINDOW)
                    self.assertEqual(result.status, 'unavailable')
                    self.assertFalse(result.data.get('records'))
                self.assertEqual(self.run_tool(tool, [], **WINDOW).status, 'empty')

    def test_incomplete_or_conflicting_response_cannot_prove_a_negative(self):
        for tool in TOOLS:
            bad = dict(notice(1), 公告时间='2023-09-30', 公告标题='年报')
            with self.subTest(tool=tool):
                result = self.run_tool(tool, [notice(2), bad], **WINDOW, keyword='年报')
                self.assertEqual(result.status, 'unavailable')
                for mismatch in (dict(notice(1), announcementId='wrong-id'),
                                 dict(notice(1), ts_code='300149.SH')):
                    self.assertEqual(self.run_tool(tool, [mismatch], **WINDOW).status, 'unavailable')

    def test_wrong_exchange_does_not_match_a_financial_statement(self):
        rows = [{'ts_code':'300149.SH','end_date':'20260930','roe':0}]
        self.assertEqual(self.run_tool('financials_lookup',rows,periods=1).status, 'unavailable')

    def test_missing_latest_period_does_not_shift_entire_window_to_2020(self):
        result = self.run_tool('financials_lookup',[{'指标':'收入','20201231':1,'20200930':2}],periods=4)
        self.assertNotEqual(result.status,'ok')
        self.assertEqual(result.data['report_periods'],[])
        self.assertEqual(result.data['missing_periods'],['20260930','20260630','20260331','20251231'])
        rows = [{'end_date':'20210531','roe':8},{'end_date':'20260630','roe':9}]
        result = self.run_tool('financials_lookup',rows,periods=2)
        self.assertEqual(result.status,'ok')
        self.assertEqual(result.data['records'],rows[1:])
        self.assertEqual(result.data['missing_periods'],['20260930'])

    def test_four_periods_select_columns_not_metrics_and_return_gaps(self):
        dates = [f'{year}{day}' for year in range(2026, 1994, -1) for day in ('0930','0630','0331')
                 if not (year == 2026 and day == '0630')]
        for num in (71,77,83):
            with self.subTest(num=num):
                frame = [dict({'选项':'盈利','指标':f'原始指标{i}'},
                              **{date: i*100+j for j,date in enumerate(dates[:num])}) for i in range(95)]
                for periods in (1,4):
                    result = self.run_tool('financials_lookup', frame, periods=periods)
                    self.assertEqual(result.status, 'ok', result.error)
                    records = result.data['records']
                    self.assertEqual(len(records), len(frame))
                    self.assertEqual(result.data['report_periods'], ['20260930'] if periods == 1 else ['20260930','20260331'])
                    self.assertTrue(all(set(r) == {'指标','选项', *result.data['report_periods']} for r in records))
                    self.assertEqual(records[-1]['20260930'], 9400)
                    self.assertEqual(result.data['missing_periods'], [] if periods == 1 else ['20260630','20251231'])

    def test_financial_page_is_bounded_and_resumes_only_same_version(self):
        rows = [{'指标':f'指标{i}'+'值'*120,'选项':'盈利','20260930':i} for i in range(420)]
        result = self.run_tool('financials_lookup', rows, periods=1)
        self.assertEqual(result.status, 'ok', result.error)
        self.assertTrue(result.data.get('next_cursor'))
        numbers, seen = [], set()
        cursor = result.data['next_cursor']
        while True:
            self.assertEqual(result.data['as_of'],'2026-12-22')
            self.assertEqual(self.gateway.fetch.call_args.args[0].end_date,'2026-12-22')
            self.assertLessEqual(len(json.dumps(result.model_dump(mode='json'), ensure_ascii=False).encode()),100000)
            self.assertEqual(result.data['record_start'],len(numbers)+1)
            numbers.extend(row['20260930'] for row in result.data['records'])
            self.assertEqual(result.data['record_end'],len(numbers))
            if not result.data.get('next_cursor'):
                self.assertIsNone(result.data['next_query'])
                break
            self.assertNotIn(result.data['next_cursor'], seen)
            seen.add(result.data['next_cursor'])
            self.assertEqual(result.data['next_query'], dict(periods=1, frequency='quarterly', as_of='2026-12-22',
                                                            cursor=result.data['next_cursor']))
            result = self.run_tool('financials_lookup', rows, **result.data['next_query'])
            self.assertEqual(result.status, 'ok', result.error)
        self.assertEqual(numbers, list(range(len(rows))))
        rows[-1]['20260930'] = -1
        self.assertEqual(self.run_tool('financials_lookup', rows, periods=1, cursor=cursor).status, 'unavailable')


class DisclosurePageTests(unittest.TestCase):
    def _page(self, rows):
        return {'totalAnnouncement':35, 'announcements':[
            {'secCode':SYMBOL, 'orgId':'issuer', 'announcementId':str(i),
             'announcementTime':int(datetime.fromisoformat(notice(i)['公告时间']).replace(
                 tzinfo=timezone.utc).timestamp()*1000), 'announcementTitle':'公告'} for i in rows]}

    def test_unordered_pages_must_be_complete_before_limit(self):
        from huohuo.data_plane.cninfo_pages import _page_records
        from huohuo.data_plane.disclosures import select_disclosures
        session = Mock()
        pages = [dict(self._page(list(range(0,35,2))+list(range(1,25,2))),totalpages=1,hasMore=True),
                 dict(self._page(range(25,35,2)),totalpages=1,hasMore=False)]
        session.post.return_value.json.side_effect = pages
        rows = _page_records(session,SYMBOL,'issuer',WINDOW['start_date'],WINDOW['end_date'],'年报')
        self.assertEqual(len(rows),35)
        args = [c.kwargs['data'] for c in session.post.call_args_list]
        self.assertEqual([item['pageNum'] for item in args],['1','2'])
        self.assertTrue(all(item['seDate']=='2026-10-01~2026-12-19' and item['searchkey']=='年报' for item in args))
        latest,info = select_disclosures(rows,SYMBOL,'20261001','20261219',limit=12)
        self.assertEqual([x['announcementId'] for x in latest], [str(i) for i in range(34,22,-1)])
        self.assertTrue(info['truncated'])
        self.assertEqual(info['matching_count'],35)

    def test_true_empty_and_incomplete_source_are_distinct(self):
        from huohuo.data_plane.cninfo_pages import _page_records
        session = Mock()
        def read():
            return _page_records(session,SYMBOL,'issuer',WINDOW['start_date'],WINDOW['end_date'],'')
        session.post.return_value.json.return_value = {'totalAnnouncement':0,'announcements':None}
        self.assertEqual(read(),[])
        invalid=self._page([0])
        invalid['totalAnnouncement']=1
        invalid['announcements'][0]['secCode']='600519'
        session.post.return_value.json.return_value=invalid
        with self.assertRaises(ValueError):
            read()
        for last in (self._page(range(30,34)), {'totalAnnouncement':0}, TimeoutError()):
            session.post.return_value.json.side_effect = [self._page(range(30)),last]
            with self.assertRaises((ValueError,TimeoutError)):
                read()
        for first,last in [(self._page(range(30)),self._page(range(5))),
                           (dict(self._page(range(30)),hasMore=False),self._page(range(30,35))),
                           (dict(self._page(range(30)),totalRecordNum=36),self._page(range(30,35)))]:
            session.post.return_value.json.side_effect = [first,last]
            with self.assertRaises(ValueError):
                read()

    def test_corrections_retain_distinct_ids_and_same_time_order_is_stable(self):
        from huohuo.data_plane.disclosures import select_disclosures
        a,b = [dict(notice(1),announcementId=identifier,公告标题=title,
                    公告链接=f'https://example.test/a?announcementId={identifier}')
               for identifier,title in [('abc','原文'),('bcd','更正')]]
        selected,info=select_disclosures([b,a,b],SYMBOL,'20261001','20261219')
        self.assertEqual([row['announcementId'] for row in selected],['abc','bcd'])
        self.assertEqual(info['duplicate_count'],1)
