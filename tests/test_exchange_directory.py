"""Synthetic exchange responses only. No network, cache or identity service."""
import io
import json
import re
import unittest
from copy import deepcopy
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

import requests
from openpyxl import Workbook

from huohuo.research_entities import exchange_directory as directory


def response(body, status=200, location=None):
    result = requests.Response()
    result.status_code = status
    result.raw = io.BytesIO(body)
    if location:
        result.headers['Location'] = location
    return result


def bse_pages():
    rows = [{'xxzqdm': code, 'xxzqjc': f'合成股份{i}', 'xxzqjb': 'T', 'xxfcbj': '2',
             'xxhbzl': '00', 'xxjsrq': '20261222', 'xxzxsbsl': 100}
            for i, code in enumerate(('920002', '920185', '920982'))]
    rows[0].update(fxssrq='20240409', xxywjc=' EXAMPLE ', xxisin='CN0000000001')
    return [{'number': i, 'size': 2, 'totalElements': 3, 'totalPages': 2,
             'firstPage': i == 0, 'lastPage': i == 1, 'numberOfElements': len(part),
             'content': part} for i, part in enumerate((rows[:2], rows[2:]))]


def bse_response(page):
    return response(('null(' + json.dumps([page], ensure_ascii=False) + ')').encode())


HEADERS = ['Stock Code', 'Name of Securities', 'Category', 'Sub-Category',
           'Trading Currency', 'ISIN', 'Board Lot', 'RMB Counter']
MAIN, GEM = 'Equity Securities (Main Board)', 'Equity Securities (GEM)'
HK_ROWS = [
    ['00001', 'SAMPLE-W', 'Equity', MAIN, 'HKD', '            ', '1,000'],
    ['00285', 'SAMPLE TWO', 'Equity', MAIN, 'HKD', 'HK0000000002', None],
    [700, 'SAMPLE THREE', 'Equity', MAIN, 'HKD', 'KY0000000003', 100],
    ['01211', 'SAMPLE FOUR', 'Equity', MAIN, 'HKD', 'CN0000000004', '200', '81211'],
    ['01270', 'SAMPLE-SS', 'Equity', MAIN, 'HKD'],
    ['01300', 'HOLDINGS', 'Equity', 'Investment Companies', 'HKD'],
    ['01400', 'RECEIPT', 'Equity', 'Depositary Receipts', 'HKD'],
    ['01500', 'TRADE', 'Equity', 'Trading Only Securities', 'HKD'],
    ['01600', 'REIT', 'Real Estate Investment Trusts', None, 'HKD'],
    ['02800', 'ETF', 'Exchange Traded Products', 'Exchange Traded Funds', 'HKD'],
    ['02945', 'TEMP', 'Equity', MAIN, 'HKD'],
    ['04600', 'PREFERRED', 'Equity', MAIN, 'HKD'],
    ['07800', 'SAMPLE-Z', 'Equity', MAIN, 'HKD'],
    ['08001', 'GEM SAMPLE-P', 'Equity', GEM, 'HKD', 'HK0000000005', '5,000'],
    ['08589', 'SAMPLE RTS', 'Equity', GEM, 'HKD'],
    ['12000', 'WARRANT', 'Derivative Warrants', None, 'HKD'],
    ['41000', 'DEBT', 'Debt Securities', None, 'USD'],
    ['69000', 'CBBC', 'Callable Bull/Bear Contracts', None, 'HKD'],
    ['81211', 'SAMPLE FOUR-R', 'Equity', MAIN, 'RMB', 'CN0000000004', '200'],
    ['89988', 'SAMPLE-WR', 'Equity', MAIN, 'RMB', 'KY0000000007', '50'],
]


def hk_file(rows=HK_ROWS, headers=HEADERS):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = 'ListOfSecurities'
    sheet.append(['List of Securities'])
    sheet.append(['Updated as at 22/12/2026'])
    sheet.append(headers)
    for row in rows:
        sheet.append(row)
    sheet.append([None] * len(headers))
    original, output = io.BytesIO(), io.BytesIO()
    workbook.save(original)
    # The real ListOfSecurities.xlsx declares only eight rows, even with thousands of records.
    with ZipFile(original) as source, ZipFile(output, 'w', ZIP_DEFLATED) as target:
        for name in source.namelist():
            data = source.read(name)
            if name == 'xl/worksheets/sheet1.xml':
                data = re.sub(rb'<dimension ref="[^"]+"', b'<dimension ref="A1:H8"', data)
            target.writestr(name, data)
    return output.getvalue()


class ExchangeDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.request = self.enterContext(patch.object(requests.Session, 'request'))
        # Small fixtures exercise the same mandatory sample, distribution and source checks.
        self.floors = patch.multiple(directory, _MIN_BSE_STOCKS=3,
                                     _MIN_HKEX_STOCKS=5, _MIN_HKEX_CODES=10)
        self.floors.start()
        self.addCleanup(self.floors.stop)

    def load(self, exchange, *responses):
        self.request.side_effect = responses
        return directory.load_exchange_catalog(exchange)

    def rejected(self, exchange, *responses):
        with self.assertRaises(ValueError) as raised:
            self.load(exchange, *responses)
        self.assertNotIn('hidden-token', str(raised.exception))
        self.assertIn(exchange, str(raised.exception))

    def test_only_registered_exchanges_can_start_a_request(self):
        for value in ('SSE', 'bse', 'https://example.invalid/hidden-token', None):
            with self.subTest(value=value), self.assertRaises(ValueError) as raised:
                directory.load_exchange_catalog(value)
            self.assertNotIn('hidden-token', str(raised.exception))
        self.request.assert_not_called()

    def test_bse_single_session_reads_every_page_and_preserves_source_facts(self):
        url = 'https://www.bse.cn/nqxxController/nqxxCnzq.do'
        rows = self.load('BSE', response(b'', 307, url), *map(bse_response, bse_pages()))
        self.assertEqual([r['code'] for r in rows], ['920002', '920185', '920982'])
        self.assertEqual(rows[0], {'exchange': 'BSE', 'code': '920002', 'name': '合成股份0',
            'directory_as_of': '2026-12-22',
            'kind': 'stock', 'aliases': ['EXAMPLE'], 'attributes': {'currency': 'CNY',
                'share_class': 'A', 'listing_date': '2024-04-09', 'isin': 'CN0000000001'}})
        self.assertEqual(rows[1]['attributes'], {'currency': 'CNY', 'share_class': 'A'})
        self.assertEqual(rows[1]['aliases'], [])
        calls = self.request.call_args_list
        self.assertEqual([int(c.kwargs['data']['page']) for c in calls], [0, 0, 1])
        for call in calls:
            self.assertEqual(call.args[:2], ('POST', url))
            self.assertEqual(call.kwargs['data']['xxfcbj[]'], '2')
            self.assertEqual(call.kwargs['data']['typejb'], 'T')
            self.assertFalse(call.kwargs['allow_redirects'])
            self.assertTrue(call.kwargs['timeout'])

    def test_bse_rejects_gaps_repeats_and_changed_pagination(self):
        for change in ({'number': 0}, {'number': True}, {'numberOfElements': 2},
                       {'size': 3}, {'totalPages': 3}, {'totalElements': 4},
                       {'firstPage': True}, {'lastPage': False}, {'content': []}):
            pages = bse_pages()
            pages[1].update(change)
            with self.subTest(change=change):
                self.rejected('BSE', *map(bse_response, pages))
        pages = bse_pages()
        pages[0]['totalPages'] = 1
        self.rejected('BSE', bse_response(pages[0]))
        self.rejected('BSE', bse_response(bse_pages()[0]), requests.Timeout('hidden-token'))

    def test_bse_rejects_bad_keys_non_stocks_missing_samples_and_mixed_dates(self):
        for field, value in [('xxzqdm', '835185'), ('xxzqdm', '920185'), ('xxzqdm', '920981'),
                             ('xxzqdm', 920982), ('xxzqjc', '   '), ('xxzqjb', 'F'),
                             ('xxfcbj', '1'), ('xxhbzl', '01'), ('xxjsrq', '20261223'),
                             ('fxssrq', '20260231'), ('fxssrq', '2026111'), ('xxisin', 'hidden-token')]:
            pages = bse_pages()
            pages[1]['content'][0][field] = value
            with self.subTest(field=field, value=value):
                self.rejected('BSE', *map(bse_response, pages))
        self.rejected('BSE', response(b'callback([{"hidden-token":1}])'))

    def test_hkex_uses_named_columns_scans_past_row_8_and_retains_separate_counters(self):
        rows = self.load('HKEX', response(hk_file()))
        self.assertEqual([r['code'] for r in rows],
                         ['00001', '00285', '00700', '01211', '08001', '81211', '89988'])
        self.assertTrue(all(r['exchange'] == 'HKEX' and r['kind'] == 'stock'
                            and r['aliases'] == [] for r in rows))
        by_code = {r['code']: r['attributes'] for r in rows}
        self.assertEqual(rows[0]['name'], 'SAMPLE-W')
        self.assertEqual({r["directory_as_of"] for r in rows},{"2026-12-22"})
        self.assertEqual(by_code['00001']['lot_size'], 1000)
        self.assertNotIn('isin', by_code['00001'])
        self.assertNotIn('lot_size', by_code['00285'])
        self.assertEqual(by_code['00700']['lot_size'], 100)
        self.assertEqual(by_code['01211']['currency'], 'HKD')
        self.assertEqual(by_code['01211']['rmb_counter'], '81211')
        self.assertEqual(by_code['81211']['currency'], 'CNY')
        self.assertEqual(by_code['81211']['isin'], by_code['01211']['isin'])
        self.assertEqual(by_code['08001']['board'], 'GEM')
        self.assertNotIn('rmb_counter', by_code['81211'])
        call = self.request.call_args
        self.assertEqual(call.args[:2], ('GET',
            'https://www.hkex.com.hk/eng/services/trading/securities/securitieslists/ListOfSecurities.xlsx'))
        self.assertTrue(call.kwargs['timeout'])

    def test_hkex_missing_or_invalid_pair_hint_does_not_discard_the_counter(self):
        for hint in (None, 'not-a-code', '01211'):
            rows = deepcopy(HK_ROWS)
            rows[3][7] = hint
            rows[-2][5] = 'CN0000000008'
            with self.subTest(hint=hint):
                result = self.load('HKEX', response(hk_file(rows)))
                counters = {r['code']: r['attributes'] for r in result}
                self.assertNotIn('rmb_counter', counters['01211'])
                self.assertEqual(counters['81211']['isin'], 'CN0000000008')
                self.assertEqual(counters['01211']['isin'], 'CN0000000004')

    def test_hkex_rejects_a_blank_isin_column_and_missing_market_segments(self):
        rows = deepcopy(HK_ROWS)
        for row in rows:
            if len(row) > 5:
                row[5] = '  '
        self.rejected('HKEX', response(hk_file(rows)))
        self.rejected('HKEX', response(hk_file([row for row in HK_ROWS if row[3] != GEM])))
        self.rejected('HKEX', response(hk_file(HK_ROWS[:-1])))

    def test_hkex_rejects_all_stocks_mislabeled_as_gem(self):
        rows = deepcopy(HK_ROWS)
        for row in rows:
            if row[3] == MAIN:
                row[3] = GEM
        self.rejected('HKEX', response(hk_file(rows)))

    def test_hkex_rejects_invalid_keys_fields_and_changed_sample_types(self):
        for col, value in [(0, '0070X'), (0, '007000'), (0, '00701'), (0, True),
                           (1, '  '), (2, 'Derivative Warrants'), (3, 'Depositary Receipts'),
                           (4, 'USD'), (4, 'RMB'), (5, 'hidden-token'),
                           (6, '1,00'), (6, -1), (6, 5.8)]:
            rows = deepcopy(HK_ROWS)
            rows[2][col] = value
            with self.subTest(col=col, value=value):
                self.rejected('HKEX', response(hk_file(rows)))

    def test_hkex_rejects_wrong_headers_truncation_and_duplicate_in_other_category(self):
        for body in (b'not an xlsx: hidden-token', hk_file(headers=['Code'] + HEADERS[1:]),
                     hk_file(headers=HEADERS + ['ISIN']), hk_file(HK_ROWS[:5]),
                     hk_file(HK_ROWS[:-2]), hk_file(HK_ROWS + [['00700', 'BAD', 'Debt Securities']])):
            self.rejected('HKEX', response(body))

    def test_tiny_directories_do_not_pass_by_including_only_known_samples(self):
        self.floors.stop()
        self.rejected('BSE', *map(bse_response, bse_pages()))
        self.rejected('HKEX', response(hk_file()))

    def test_http_failures_do_not_leak_data_or_redirect_off_exchange(self):
        for exchange in ('BSE', 'HKEX'):
            for failure in (requests.ConnectionError('hidden-token'), response(b'hidden-token', 403),
                            response(b'', 307, 'https://example.invalid/hidden-token')):
                self.request.reset_mock()
                self.rejected(exchange, failure)
                self.request.assert_called_once()
        with patch.object(directory, '_MAX_BYTES', 8):
            self.rejected('HKEX', response(hk_file()))
        with patch.object(directory, '_MAX_UNPACKED', 8):
            self.rejected('HKEX', response(hk_file()))

    def test_download_budget_is_shared_across_bse_pages(self):
        with patch.object(directory.time, 'monotonic', side_effect=[0, 0, 1, 100]):
            with self.assertRaisesRegex(directory.ExchangeDirectoryError, '超时'):
                self.load('BSE', *map(bse_response, bse_pages()))
        self.request.assert_called_once()


if __name__ == '__main__':
    unittest.main()
