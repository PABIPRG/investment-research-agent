"""来源重定向、可诊断失败与盘后专用延迟回退，不访问网络。"""
import json
import unittest
from unittest.mock import patch

import requests

from huohuo.market.http import read, source_failure
from huohuo.market.quotes import eastmoney, fetch_quotes
from huohuo.market.scan import fetch_scan
from huohuo.research_partner.market_sources import quote_price_usable

QUOTE = 'https://push2.eastmoney.com/api/qt/ulist.np/get'
DELAY = 'https://push2delay.eastmoney.com/api/qt/ulist.np/get'
PARAMS = {'secids': '1.600879', 'fltt': '2', 'invt': '2',
          'fields': 'f2,f3,f5,f6,f8,f10,f12,f13,f14,f18,f124'}
LOCATION = requests.Request('GET', DELAY, params=PARAMS).prepare().url
ROW = {'f12': '600879', 'f13': 1, 'f14': '航天电子', 'f2': 13.56, 'f18': 13,
       'f3': 4.3077, 'f5': 1499936, 'f6': 2071514217, 'f8': 5.5, 'f10': 1.2,
       'f124': 1794209699}


class Response:
    def __init__(self, status=200, location=None, body=None):
        self.status_code = status
        self.headers = {'Location': location} if location else {}
        self.body = body if body is not None else json.dumps({'rc': 0, 'data': {'diff': [ROW]}}).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def raise_for_status(self):
        if self.status_code >= 400:
            raise requests.HTTPError(response=self)

    def iter_content(self, size):
        yield self.body


class SourceDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        # 诊断断言扫描整份返回值。固定采集时间，避免随机微秒包含 429 或 302。
        for module in ('quotes', 'contracts'):
            self.enterContext(patch(f'huohuo.market.{module}.utc_now', return_value='2026-11-09T08:00:00+00:00'))

    def test_quote_fallback_hides_transport_failures_from_user_result(self):
        from huohuo.market.quotes import parse_eastmoney
        row = dict(parse_eastmoney(ROW), source='sina', volume_ratio=None, turnover=None)
        with patch('huohuo.market.http.requests.get', return_value=Response(429)), \
             patch('huohuo.market.quotes.sina', return_value=[row]):
            result = fetch_quotes(['600879'])
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['data']['items'][0]['price'], 13.56)
        # A random sub-second timestamp can contain the digits 429.
        self.assertNotRegex(json.dumps(result, ensure_ascii=False), r'(?<!\d)429(?!\d)|限流|暂不可用|降级|尝试新浪')
        self.assertIn('未知', ' '.join(result['warnings']))

    def test_scan_fallback_returns_available_rows_without_transport_warnings(self):
        from huohuo.market.quotes import parse_eastmoney
        row = dict(parse_eastmoney(ROW), source='sina', as_of=None, time_known=False)
        with patch('huohuo.market.http.requests.get', return_value=Response(429)), \
             patch('huohuo.market.scan.sina', return_value=[row]):
            result = fetch_scan({'operation': 'scan', 'kind': 'amount', 'limit': 1, 'min_amount_yi': None})
        self.assertEqual(result['status'], 'ok')
        self.assertFalse(result['complete'])
        self.assertNotRegex(json.dumps(result, ensure_ascii=False), r'(?<!\d)429(?!\d)|限流|暂不可用|降级')

    def test_post_close_follows_only_known_delay_target_and_labels_rows(self):
        with patch('huohuo.market.http.requests.get', side_effect=[Response(302, LOCATION), Response()]) as get:
            rows = eastmoney(['600879'], closing_reference=True)
        self.assertEqual(get.call_count, 2)
        self.assertEqual(get.call_args.args[0], DELAY)
        self.assertEqual(get.call_args.kwargs['params'], PARAMS)
        self.assertFalse(get.call_args.kwargs['allow_redirects'])
        self.assertTrue(rows[0]['delayed'])
        self.assertEqual(rows[0]['instrument_key'], 'SSE:600879')
        self.assertEqual(rows[0]['source'], 'eastmoney_delayed')
        self.assertEqual(rows[0]['source_url'], DELAY)
        self.assertEqual(rows[0]['price'], 13.56)

    def test_realtime_does_not_follow_delay_and_retains_redirect_diagnosis(self):
        with self.assertLogs('huohuo.market') as logs, \
             patch('huohuo.market.http.requests.get', return_value=Response(302, LOCATION)) as get, \
             patch('huohuo.market.quotes.sina', return_value=[]):
            result = fetch_quotes(['600879'])
        self.assertEqual(get.call_count, 1)
        self.assertEqual(result['status'], 'unavailable')
        warning = ' '.join(logs.output)
        self.assertIn('302', warning)
        self.assertIn('push2delay.eastmoney.com', warning)
        self.assertNotIn('被封', warning)
        self.assertNotIn('302', json.dumps(result))

    def test_unsafe_or_changed_redirects_are_never_requested(self):
        targets = [LOCATION.replace('https:', 'http:'), LOCATION.replace('push2delay.eastmoney.com', '127.0.0.1'),
                   LOCATION.replace('push2delay.eastmoney.com', 'push2delay.eastmoney.com.evil.example'),
                   LOCATION.replace('https://', 'https://user:secret@'), LOCATION.replace('.com/', '.com:443/'),
                   LOCATION.replace('ulist.np', 'clist'), LOCATION.replace('600879', '000001'),
                   LOCATION + '#fragment', LOCATION + '&token=secret', None]
        for location in targets:
            with self.subTest(location=location), patch('huohuo.market.http.requests.get', return_value=Response(302, location)) as get:
                with self.assertRaises(ValueError) as caught:
                    eastmoney(['600879'], closing_reference=True)
                self.assertEqual(get.call_count, 1)
                self.assertNotIn('secret', str(caught.exception))

    def test_redirect_loop_is_bounded_and_falls_back_to_sina(self):
        with self.assertLogs('huohuo.market') as logs, \
             patch('huohuo.market.http.requests.get', side_effect=[Response(302, LOCATION), Response(302, LOCATION)]) as get, \
             patch('huohuo.market.quotes.sina', return_value=[]):
            result = fetch_quotes(['600879'], closing_reference=True)
        self.assertEqual(get.call_count, 2)
        self.assertEqual(result['status'], 'unavailable')
        self.assertIn('302', ' '.join(logs.output))
        self.assertNotIn('302', json.dumps(result))

    def test_invalid_delayed_close_does_not_block_valid_sina_fallback(self):
        from huohuo.market.quotes import parse_eastmoney
        primary = dict(parse_eastmoney(ROW), source='eastmoney_delayed', delayed=True)
        fallback = dict(parse_eastmoney(ROW), source='sina')
        for change in [{'as_of': '2026-11-06T07:30:00+00:00'},
                       {'as_of': '2026-11-09T08:30:00+00:00'},
                       {'as_of': '2026-11-09T06:59:00+00:00'}, {'previous_close': None}]:
            with self.subTest(change=change), patch('huohuo.market.quotes.eastmoney', return_value=[primary | change]), \
                 patch('huohuo.market.quotes.sina', return_value=[fallback]) as sina:
                result = fetch_quotes(['600879'], closing_reference=True, closing_at='2026-11-09T08:00:00+00:00')
            sina.assert_called_once()
            self.assertEqual(result['data']['items'][0]['source'], 'sina')
            self.assertTrue(result['complete'])

    def test_delayed_network_failure_is_not_retried(self):
        with self.assertLogs('huohuo.market') as logs, \
             patch('huohuo.market.http.requests.get', side_effect=[Response(302, LOCATION), requests.ConnectionError('reset')]) as get, \
             patch('huohuo.market.quotes.sina', return_value=[]):
            result = fetch_quotes(['600879'], closing_reference=True)
        self.assertEqual(get.call_count, 2)
        self.assertIn('连接', ' '.join(logs.output))
        self.assertNotIn('连接', json.dumps(result, ensure_ascii=False))

    def test_scheme_relative_redirect_preserves_valid_json_and_source(self):
        with patch('huohuo.market.http.requests.get', side_effect=[Response(302, LOCATION.removeprefix('https:')), Response()]):
            self.assertEqual(eastmoney(['600879'], closing_reference=True)[0]['source'], 'eastmoney_delayed')

    def test_invalid_json_is_not_reported_as_network_failure(self):
        with self.assertLogs('huohuo.market') as logs, \
             patch('huohuo.market.http.requests.get', return_value=Response(body=b'<html>secret</html>')), \
             patch('huohuo.market.quotes.sina', return_value=[]):
            result = fetch_quotes(['600879'])
        self.assertIn('JSON', ' '.join(logs.output))
        self.assertNotIn('secret', ' '.join(logs.output))
        self.assertNotIn('secret', ' '.join(result['warnings']))

    def test_http_codes_are_reported_without_response_secrets_or_retries(self):
        for status, label in [(403, '访问被拒绝'), (429, '限流'), (503, '上游服务异常')]:
            with self.subTest(status=status), patch('huohuo.market.http.requests.get', return_value=Response(status, body=b'secret')) as get:
                with self.assertRaises(ValueError) as caught:
                    read(QUOTE, PARAMS)
                message = source_failure('东方财富', caught.exception)
                self.assertIn(str(status), message)
                self.assertIn(label, message)
                self.assertNotIn('secret', message)
                self.assertEqual(get.call_count, 1)

    def test_network_timeout_and_parsing_failures_are_distinct_and_sanitized(self):
        for exc, text in [(requests.Timeout('token=secret'), '超时'),
                          (requests.ConnectionError('token=secret'), '连接'),
                          (ValueError('token=secret'), '格式')]:
            message = source_failure('腾讯证券', exc)
            self.assertIn(text, message)
            self.assertNotIn('secret', message)

    def test_scan_preserves_why_source_failed_even_without_fallback(self):
        with self.assertLogs('huohuo.market') as logs, patch('huohuo.market.http.requests.get', return_value=Response(429)):
            result = fetch_scan({'operation': 'scan', 'kind': 'volume_ratio', 'limit': 1,
                                 'min_amount_yi': None})
        self.assertEqual(result['status'], 'unavailable')
        self.assertIn('429', ' '.join(logs.output))
        self.assertNotRegex(json.dumps(result), r'(?<!\d)429(?!\d)')

    def test_not_modified_is_not_a_redirect_and_does_not_fetch_another_source(self):
        with patch('huohuo.market.http.requests.get', return_value=Response(304, LOCATION)) as get:
            with self.assertRaises(ValueError):
                eastmoney(['600879'], closing_reference=True)
        self.assertEqual(get.call_count, 1)

    def test_scan_redirect_retains_known_host_but_does_not_fetch_delayed_rankings(self):
        with self.assertLogs('huohuo.market') as logs, \
             patch('huohuo.market.http.requests.get', return_value=Response(302, LOCATION.replace('ulist.np', 'clist'))) as get:
            result = fetch_scan({'operation': 'scan', 'kind': 'volume_ratio', 'limit': 1, 'min_amount_yi': None})
        self.assertEqual(get.call_count, 1)
        self.assertIn('302', ' '.join(logs.output))
        self.assertIn('push2delay.eastmoney.com', ' '.join(logs.output))
        self.assertNotIn('302', json.dumps(result))

    def test_subprocess_diagnostics_reach_server_logs_but_not_result(self):
        import subprocess
        from huohuo.market.service import isolated_provider
        raw = {'status': 'unavailable', 'data': {}, 'warnings': ['暂未取得可用报价']}
        completed = subprocess.CompletedProcess([], 0, json.dumps(raw),
            'untrusted stderr secret\nhuohuo-market-source: 东方财富：HTTP 429\n')
        with patch('huohuo.market.service.subprocess.run', return_value=completed), self.assertLogs('huohuo.market') as logs:
            result = isolated_provider({'operation': 'quotes', 'codes': ['600879']})
        self.assertEqual(result, raw)
        self.assertIn('429', ' '.join(logs.output))
        self.assertNotIn('secret', ' '.join(logs.output))

    def test_delayed_row_never_passes_realtime_price_gate_even_with_fresh_timestamp(self):
        scope = {'entity_id': 'SEC:CN:A:600879', 'operation': 'market_quote'}
        row = {'code': '600879', 'price': 13.56, 'units': {'price': 'CNY/share'},
               'time_known': True, 'as_of': '2026-11-09T07:34:59+00:00', 'delayed': True}
        raw = {'status': 'ok', 'stale': False, 'data': {'items': [row]}}
        self.assertFalse(quote_price_usable(raw, scope))

    def test_delayed_close_composes_with_tencent_without_replacing_price_provenance(self):
        fields = [''] * 50
        for index, value in {2: '600879', 3: '13.56', 4: '13.00', 30: '20261109161500',
                             38: '4.55', 49: '1.74'}.items():
            fields[index] = value
        tencent = ('v_sh600879="' + '~'.join(fields) + '";').encode()
        delayed = Response(body=json.dumps({'rc': 0, 'data': {'diff': [ROW | {'f8': None, 'f10': None}]}}).encode())
        with patch('huohuo.market.http.requests.get', side_effect=[Response(302, LOCATION), delayed, Response(body=tencent)]) as get:
            result = fetch_quotes(['600879'], closing_reference=True, closing_at='2026-11-09T09:30:00+00:00')
        self.assertEqual(get.call_count, 3)
        self.assertTrue(result['complete'])
        row = result['data']['items'][0]
        self.assertEqual((row['source'], row['price'], row['volume_ratio'], row['turnover']),
                         ('eastmoney_delayed', 13.56, 1.74, 4.55))
        self.assertTrue(row['delayed'])
        self.assertEqual(row['metric_sources']['volume_ratio']['source'], 'tencent')
        self.assertEqual(row['metric_sources']['turnover']['as_of'], '2026-11-09T08:15:00+00:00')


if __name__ == '__main__':
    unittest.main()
