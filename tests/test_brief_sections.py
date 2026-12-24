"""Brief sections retain useful results and bound slow public sources."""
import time
import unittest
from collections import deque
from datetime import datetime
from unittest.mock import patch

from huohuo.market.contracts import CN, UNITS, envelope, source_time
from huohuo.market.provider import brief
from huohuo.market.brief_basis import validate_brief_basis
from test_market_brief_basis import KnownCalendar, fixture


def slow_or_ready(request):
    if request['slow']:
        time.sleep(3)
    return {'ready': True}


class BoundedSourceTests(unittest.TestCase):
    def test_ready_section_survives_other_timeout_and_children_stop(self):
        from huohuo.market.source_jobs import run_sources
        import multiprocessing
        before = {p.pid for p in multiprocessing.active_children()}
        start = time.monotonic()
        results = dict(run_sources(deque([('ready', {'slow': False}), ('slow', {'slow': True})]),
                                   slow_or_ready, deadline=start + 2))
        self.assertEqual(results['ready'], {'ready': True})
        self.assertEqual(results['slow']['source_error'], 'timeout')
        self.assertLess(time.monotonic() - start, 3.5)
        self.assertEqual({p.pid for p in multiprocessing.active_children()}, before)


class SectionAdmissionTests(unittest.TestCase):
    def test_versioned_brief_accepts_valid_price_with_optional_failures(self):
        raw = fixture()
        raw['data'].update(brief_schema_version=2, technical={'600519': envelope('technical', {}, status='unavailable', complete=False)},
                           directed_news={'600519': envelope('news', {}, status='unavailable', complete=False)})
        raw['complete'] = False
        raw['data']['news'].update(status='unavailable', complete=False)
        result = validate_brief_basis(raw, 'post', KnownCalendar(), now=datetime.fromisoformat('2026-10-27T16:00:00+08:00'))
        self.assertEqual(result['status'], 'ok')
        raw['data']['quotes']['complete'] = False
        self.assertEqual(validate_brief_basis(raw, 'post', KnownCalendar(), now=datetime.fromisoformat('2026-10-27T16:00:00+08:00'))['status'], 'unavailable')

    def test_oversized_news_is_bounded_without_hiding_valid_closing_reference(self):
        from huohuo.contracts import canonical
        from huohuo.research_partner.market_sources import _brief_document_bounded
        raw = fixture()
        raw['status'] = 'ok'
        raw['complete'] = True
        raw['data'].update(
            brief_schema_version=2,
            news=envelope(
                'brief_materials',
                {
                    'items': [
                        {'title': f'标题{i}', 'content': 'x' * 2000, 'published_at': '2026-10-27T07:00:00+00:00'}
                        for i in range(100)
                    ],
                    'candidates': [
                        {'title': f'候选{i}', 'content': 'y' * 2000, 'published_at': '2026-10-27T07:00:00+00:00'}
                        for i in range(30)
                    ],
                    'sources': [],
                },
                complete=True,
            ),
            directed_news={'600519': envelope('news', {'items': []}, status='empty')},
            technical={'600519': envelope(
                'technical',
                {'bars': [{'date': f'2026-10-{i % 28 + 1:02d}', 'close': i} for i in range(200)]},
                complete=True,
            )},
        )
        document = {
            'scope': {'entity_id': 'SEC:CN:A:600519', 'exchange': 'SSE', 'operation': 'market_brief', 'period': 'post'},
            'method': 'market_v1',
            'values': raw['data'],
            'raw': raw,
            'limitations': [],
        }
        bounded = _brief_document_bounded(document)
        self.assertLessEqual(len(canonical(bounded).encode()), 95_000)
        self.assertEqual(bounded['values'], bounded['raw']['data'])
        self.assertLessEqual(len(bounded['values']['news']['data']['items']), 30)
        self.assertLessEqual(len(bounded['values']['news']['data']['candidates']), 6)
        self.assertFalse(bounded['values']['news']['complete'])
        self.assertFalse(bounded['raw']['complete'])
        self.assertTrue(bounded['partial'])
        self.assertIn('资料条目超过单次证据上限', '\n'.join(bounded['limitations']))


class StableContentTests(unittest.TestCase):
    def test_query_cutoff_does_not_trigger_research_but_real_content_does(self):
        import copy
        from huohuo.research_partner.market_sources import content_version
        first = {'values': {'brief_schema_version': 2, 'news_cutoff': '2026-11-12T16:00:00+08:00',
                 'directed_news': {'000001': {'data': {'items': [{'id': 'NEWS_one', 'title': '真实标题'}],
                 'query_window': {'since': '2026-11-12T00:00:00+08:00', 'until': '2026-11-12T16:00:00+08:00'}}}},
                 'technical': {'000001': {'data': {'through': '2026-11-12', 'indicators': {'ma': {'ma20': 12}}}}}}}
        later = copy.deepcopy(first)
        later['values']['news_cutoff'] = '2026-11-12T16:05:00+08:00'
        later['values']['directed_news']['000001']['data']['query_window']['until'] = '2026-11-12T16:05:00+08:00'
        self.assertEqual(content_version(first), content_version(later))
        later['values']['directed_news']['000001']['data']['items'].append({'id': 'NEWS_two', 'title': '新消息'})
        self.assertNotEqual(content_version(first), content_version(later))
        later = copy.deepcopy(first)
        later['values']['technical']['000001']['data']['indicators']['ma']['ma20'] = 13
        self.assertNotEqual(content_version(first), content_version(later))


def request_timeout(request):
    import requests
    raise requests.ReadTimeout('controlled source timeout')


class SourceClassificationTests(unittest.TestCase):
    def test_http_timeout_is_not_misreported_as_unavailable(self):
        from huohuo.market.source_jobs import run_sources
        result = dict(run_sources(deque([('news', {})]), request_timeout, deadline=time.monotonic() + 1))
        self.assertEqual(result['news'], {'source_error': 'timeout'})

    def test_news_window_filters_future_and_unknown_times_without_claiming_complete(self):
        from huohuo.market.news import fetch_news
        now = datetime.fromisoformat('2026-11-12T09:10:00+08:00')
        def sources(jobs, reader, **kwargs):
            yield 'eastmoney', [{'id': 'before', 'title': '盘前公告', 'published_at': '2026-11-12T09:00:00+08:00', 'time_known': True},
                                {'id': 'after', 'title': '晚于执行', 'published_at': '2026-11-12T09:11:00+08:00', 'time_known': True},
                                {'id': 'unknown', 'title': '时间不明', 'published_at': None, 'time_known': False}]
            yield 'sina', {'source_error': 'timeout'}
        with patch('huohuo.market.news.run_sources', side_effect=sources):
            result = fetch_news({'code': '000001'}, deadline=time.monotonic() + 5, until=now)
        self.assertEqual([item['id'] for item in result['data']['items']], ['before'])
        self.assertFalse(result['complete'])
        self.assertEqual(result['data']['query_window']['unknown_time_count'], 1)
        self.assertEqual(result['data']['sources'][1]['reason'], 'timeout')


class DirectedHeadlineTests(unittest.TestCase):
    def test_code_tagged_other_company_news_is_preserved_but_not_claimed_as_subject_news(self):
        from huohuo.market.provider import _brief_source
        from huohuo.notifications.brief_conclusion import _news
        news = envelope('eastmoney', {'items': [
            {'title': '甬金科技集团股份有限公司关于为子公司提供担保的进展公告', 'published_at': '2026-11-12T02:47:00+08:00', 'content': '', 'url': 'https://example.com/other'},
            {'title': '上证指数（000001）收盘上涨', 'published_at': '2026-11-12T02:46:30+08:00', 'content': '', 'url': 'https://example.com/index'},
            {'title': '平安银行融资余额变化', 'published_at': '2026-11-12T02:46:00+08:00', 'content': '', 'url': 'https://example.com/bank'}]}, complete=True)
        with patch('huohuo.market.provider.fetch_news', return_value=news):
            section = _brief_source({'kind': 'directed_news', 'code': '000001', 'name': '平安银行', 'since': '2026-11-12T00:00:00+08:00', 'until': '2026-11-12T16:00:00+08:00', 'deadline': time.monotonic()+10})
        self.assertEqual(section['data']['unconfirmed_count'], 2)
        self.assertEqual(len(section['data']['items']), 3)
        text = '\n'.join(_news(section))
        self.assertIn('平安银行融资余额变化', text)
        self.assertNotIn('甬金', text)
        self.assertNotIn('上证指数', text)
        section['data']['items'] = section['data']['items'][1:]
        self.assertIn('候选标题未明确提及本股', _news(section)[0])
        self.assertNotIn('条目为空', _news(section)[0])


class MarketContextRenderingTests(unittest.TestCase):
    def test_breadth_and_industry_gaps_are_explicit_but_useful(self):
        from huohuo.notifications.brief_conclusion import _breadth, _industry_context
        breadth = envelope(
            "eastmoney",
            {
                "up_count": 3200,
                "down_count": 1800,
                "flat_count": 200,
                "limit_up_candidates": 42,
                "limit_down_candidates": 5,
            },
            complete=False,
        )
        industry = envelope(
            "akshare.stock_fund_flow_industry(即时)",
            {
                "top_by_change": [{"board": "半导体", "pct_change": 3.2}],
                "bottom_by_change": [{"board": "影视", "pct_change": -1.1}],
                "top_by_net_flow": [
                    {"board": "半导体", "net_flow_source_value": 12.4}
                ],
            },
            complete=False,
        )
        breadth_text = "\n".join(_breadth(breadth))
        industry_text = "\n".join(_industry_context(industry))
        self.assertIn("上涨 3200 家", breadth_text)
        self.assertIn("涨停候选 42 家", breadth_text)
        self.assertIn("半导体 +3.20%", industry_text)
        self.assertIn("单位未独立核验", industry_text)


class StableSourceOrderTests(unittest.TestCase):
    def test_completion_order_and_outside_window_counts_do_not_create_new_content(self):
        from huohuo.market.news import fetch_news
        from huohuo.research_partner.market_sources import content_version
        at = datetime.fromisoformat('2026-11-12T16:00:00+08:00')
        def row(identity, published='2026-11-12T15:00:00+08:00'):
            return {'id': identity, 'title': identity, 'published_at': published, 'time_known': True}
        outcomes = [('sina', [row('same-time-b')]), ('cls', [row('same-time-a')])]
        with patch('huohuo.market.news.run_sources', return_value=iter(outcomes)):
            first = fetch_news({}, deadline=time.monotonic()+10, until=at)
        with patch('huohuo.market.news.run_sources', return_value=iter(reversed(outcomes))):
            second = fetch_news({}, deadline=time.monotonic()+10, until=at)
        self.assertEqual(first['data'], second['data'])
        self.assertEqual(first['source'], second['source'])
        self.assertEqual([x['id'] for x in first['data']['items']], ['same-time-b', 'same-time-a'])
        changed_count = [('sina', [row('same-time-b'), row('after-cutoff', '2026-11-12T16:01:00+08:00')]), outcomes[1]]
        with patch('huohuo.market.news.run_sources', return_value=iter(changed_count)):
            later = fetch_news({}, deadline=time.monotonic()+10, until=at)
        self.assertEqual(first['data']['items'], later['data']['items'])
        self.assertEqual(content_version({'values': first}), content_version({'values': later}))
