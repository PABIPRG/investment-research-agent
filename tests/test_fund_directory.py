"""The shared fund directory keeps source facts without importing AKShare."""
import io
import json
import subprocess
import sys
import unittest
from unittest.mock import patch

from huohuo.research_entities import fund_directory as directory
from huohuo.research_entities import security_search as search


class FundDirectoryTests(unittest.TestCase):
    def payload(self, rows=None):
        return ('var r = ' + json.dumps(rows or [
            ['513180', 'HSKJ', '恒生科技ETF华夏', '指数型-海外股票', 'HENGSHENG'],
            ['000001', 'HX', '合成基金', '混合型', 'HECHENG'],
        ], ensure_ascii=False) + ';').encode()

    def test_preserves_source_fields_and_leading_zeroes(self):
        rows = directory.parse_catalog(self.payload())
        self.assertEqual(rows[0], {'基金代码': '513180', '拼音缩写': 'HSKJ',
            '基金简称': '恒生科技ETF华夏', '基金类型': '指数型-海外股票', '拼音全称': 'HENGSHENG'})
        self.assertEqual(rows[1]['基金代码'], '000001')

    def test_missing_classification_remains_unknown(self):
        from huohuo.research_entities.security_identity import fund_records
        rows = directory.parse_catalog(self.payload([['513180', 'A', '合成ETF', None, 'A']]))
        self.assertIsNone(rows[0]['基金类型'])
        self.assertEqual(fund_records(rows)[0]['attributes']['underlying_asset_class'], 'unknown')

    def test_adapter_can_load_without_site_packages_or_akshare(self):
        code = ('import runpy,sys; runpy.run_path(sys.argv[1]); '
                'assert not any(x.split(".")[0] in ("akshare","pandas","huohuo") for x in sys.modules)')
        result = subprocess.run([sys.executable, '-I', '-S', '-B', '-c', code, directory.__file__],
                                capture_output=True, text=True, timeout=5)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_changed_format_and_invalid_or_duplicate_records(self):
        for body in [b'<html>gateway</html>', b'var r = [];', b'var r = [["513180"]];',
                     self.payload([['51318x', 'A', 'a', '股票型', 'A']]),
                     self.payload([['513180', 'A', 'a', '股票型', 'A']] * 2),
                     self.payload().replace(b'var r =', b'execute(')]:
            with self.subTest(body=body[:80]), self.assertRaises(ValueError):
                directory.parse_catalog(body)

    def test_download_has_timeout_and_body_limit(self):
        response = io.BytesIO(self.payload())
        with patch.object(directory, 'urlopen', return_value=response) as fetch:
            rows = directory.fetch_catalog()
        self.assertEqual(len(rows), 2)
        self.assertEqual(fetch.call_args.kwargs['timeout'], directory.NETWORK_TIMEOUT)
        self.assertEqual(fetch.call_args.args[0].full_url, directory.URL)
        with patch.object(directory, 'MAX_BYTES', 8), \
             patch.object(directory, 'urlopen', return_value=io.BytesIO(self.payload())):
            with self.assertRaises(ValueError):
                directory.fetch_catalog()

    def test_search_loader_launches_lightweight_script(self):
        with patch.object(search.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, '[]')) as run:
            search.load_fund_catalog()
        args = run.call_args.args[0]
        self.assertTrue(args[-1].endswith('fund_directory.py'))
        self.assertNotIn('huohuo.research_entities.security_search', args)
        self.assertLessEqual(run.call_args.kwargs['timeout'], 10)

    def test_cached_directory_reused_by_search_and_chat(self):
        from types import SimpleNamespace
        from huohuo.research_entities.toolbox.handlers.fund_index import fund_lookup
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        raw = directory.parse_catalog(self.payload())
        with patch.object(search, 'load_fund_catalog', return_value=raw) as load, \
             patch.object(search, 'suggest', return_value=[{'code': '513180', 'name': '恒生科技ETF华夏',
                 'kind': 'fund', 'exchange': 'SSE', 'fund_structure': 'etf'}]), \
             patch('huohuo.research_entities.toolbox.handlers.fund_index.ok', side_effect=lambda _, **kw: kw):
            result = search.search('513180')
            call = SimpleNamespace(params={'code': '513180'}, entities=[], tool_id='fund_lookup')
            lookup = fund_lookup(call)
        self.assertEqual(load.call_count, 1)
        self.assertEqual(result['candidates'][0]['attributes']['underlying_asset_class'], 'equity')
        self.assertEqual(lookup['source'], directory.PROVIDER)
        self.assertEqual(lookup['records'][0]['基金代码'], '513180')

    def test_concurrent_requests_share_one_download(self):
        from concurrent.futures import ThreadPoolExecutor
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        with patch.object(search, 'load_fund_catalog', return_value=directory.parse_catalog(self.payload())) as load:
            with ThreadPoolExecutor(max_workers=4) as pool:
                results = list(pool.map(lambda _: search.fund_catalog(now=1000), range(4)))
        self.assertEqual(load.call_count, 1)
        self.assertTrue(all(x['status'] == 'ok' for x in results))

    def test_failure_diagnostic_does_not_log_exception_content(self):
        search.reset_cache()
        self.addCleanup(search.reset_cache)
        with patch.object(search, 'load_fund_catalog', side_effect=TimeoutError('private-query-token')), \
             self.assertLogs(search.__name__, level='WARNING') as logs:
            result = search.fund_catalog(now=1000)
        self.assertEqual(result['status'], 'unavailable')
        self.assertIn('kind=TimeoutError', logs.output[0])
        self.assertIn('elapsed_ms=', logs.output[0])
        self.assertNotIn('private-query-token', logs.output[0])

    def test_discovery_accepts_new_and_historical_source_evidence(self):
        import sqlite3
        from contextlib import contextmanager
        from huohuo.research_entities.instrument_discovery import compose
        from storage_fixtures import repositories_for
        db = sqlite3.connect(':memory:')
        self.addCleanup(db.close)
        db.row_factory = sqlite3.Row
        db.execute('CREATE TABLE research_tool_calls (id,tool_id,result,request,created_at,principal,session)')
        class Repo:
            clock = staticmethod(lambda: 1000)
            @contextmanager
            def session(self):
                yield repositories_for(db)
        for provider in (directory.PROVIDER, 'akshare.fund_name_em'):
            db.execute('DELETE FROM research_tool_calls')
            result = {'status':'ok', 'source':provider, 'data':{'records':directory.parse_catalog(self.payload())}}
            db.execute('INSERT INTO research_tool_calls VALUES (?,?,?,?,?,?,?)',
                       ('evidence-1','fund_lookup',json.dumps(result),'{}',999,'owner','session'))
            found = compose(Repo(), 'owner', 'session', '513180', {'status':'unavailable','rows':[]})
            self.assertEqual(found['discovered_entities'][0].entity_id, 'FUND:513180')
            self.assertEqual(found['discovered_entities'][0].attributes['underlying_asset_class'], 'equity')
            self.assertEqual(found['discovered_evidence']['FUND:513180']['source'], provider)


if __name__ == '__main__':
    unittest.main()
