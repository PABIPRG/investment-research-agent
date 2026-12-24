import csv
import io
import json
import tempfile
import unittest
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.deliverables.service import Deliverables


class ReportReader(HTMLParser):
    def __init__(self, raw):
        super().__init__()
        self.tags, self.lines, self.cells, self.policy = [], [], [], ''
        self.in_cell = False
        self.feed(raw.decode('utf-8'))

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        attrs = dict(attrs)
        if tag == 'meta' and attrs.get('http-equiv') == 'Content-Security-Policy':
            self.policy = attrs['content']
        if tag == 'polyline':
            self.lines.append([tuple(map(float, pair.split(','))) for pair in attrs['points'].split()])
        if tag == 'td':
            self.in_cell = True
        if any(key.startswith('on') or key in ('href', 'src', 'srcset', 'action', 'xlink:href') for key in attrs):
            raise AssertionError(f'静态报告含活动属性 {tag}')

    def handle_data(self, data):
        if self.in_cell:
            self.cells.append(data)

    def handle_endtag(self, tag):
        if tag == 'td':
            self.in_cell = False


class DeliverablesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name) / 'workspace'
        self.evidence = {'status': 'ok', 'data': {'rows': [
            {'code': '000001', 'name': '平安银行', 'price': 12.3, 'cost': None},
        ]}, 'source': 'fixture', 'observed_at': '2026-10-29T08:00:00Z'}
        self.reads = []

        def read(principal, session, eid):
            self.reads.append((principal, session, eid))
            if (principal, session, eid) != ('alice', 'chat', 'ev1'):
                raise Invalid('证据不属于当前对话')
            return self.evidence

        self.service = Deliverables(self.root, read)

    def tearDown(self):
        self.tmp.cleanup()

    def spec(self, fmt='xlsx'):
        return {'format': fmt, 'title': '银行研究', 'content_kind': 'evidence',
                'evidence_ids': ['ev1'], 'limitations': '合成测试，非当前行情', 'tables': [
                    {'name': '数据', 'evidence_id': 'ev1', 'records_path': ['data', 'rows'],
                     'columns': [{'key': 'code', 'label': '代码', 'type': 'text'},
                                 {'key': 'name', 'label': '名称', 'type': 'text'},
                                 {'key': 'price', 'label': '价格', 'type': 'number', 'unit': '元'},
                                 {'key': 'cost', 'label': '成本', 'type': 'number', 'unit': '元'}]}]}

    def test_source_values_and_xlsx_types(self):
        from openpyxl import load_workbook
        result = self.service.create('alice', 'chat', 'call1', self.spec())
        meta, raw = self.service.download('alice', result['id'])
        wb = load_workbook(io.BytesIO(raw))
        ws = wb['数据']
        self.assertEqual([ws.cell(2, i).value for i in range(1, 5)], ['000001', '平安银行', 12.3, None])
        self.assertEqual(ws['A2'].data_type, 's')
        self.assertEqual(ws.freeze_panes, 'A2')
        self.assertEqual(ws.auto_filter.ref, 'A1:D2')
        self.assertIn('交付说明', wb.sheetnames)
        self.assertEqual(self.reads, [('alice', 'chat', 'ev1')])
        self.assertEqual(meta['sha256'], result['sha256'])

    def test_json_preserves_unknown_only_in_requested_columns(self):
        s = self.spec('json')
        with self.assertRaises(Invalid):
            self.service.create('alice','chat','unbounded',{k:v for k,v in s.items() if k != 'tables'})
        result = self.service.create('alice', 'chat', 'json', s)
        _, raw = self.service.download('alice', result['id'])
        data = json.loads(raw)
        self.assertNotIn('data',data['sources']['ev1'])
        self.assertIsNone(data['tables'][0]['rows'][0]['cost'])
        self.assertEqual(data['metadata']['content_kind'], 'evidence')

    def index_spec(self):
        self.evidence.update(tool_id='index_performance_lookup', source='akshare.stock_zh_index_daily',
                             fetched_at='2026-10-29T08:00:00Z', warnings=['数据可能过期 <img src=x>'],
                             data={'index_name': '沪深300', 'index_code': '000300', 'records': [
                                 {'date': '2026-10-29', 'close': 4130.01},
                                 {'date': '2026-10-27', 'close': None},
                                 {'date': '2026-10-28T00:00:00', 'close': 4090.31},
                                 {'date': '2026-10-26', 'close': 4101.2},
                                 {'date': '2026-10-23', 'close': 4120},
                             ]})
        return dict(format='html', title='指数走势', content_kind='evidence', evidence_ids=['ev1'],
                    limitations='合成样本 </style><script>alert(1)</script> & "来源"')

    def test_offline_report_uses_retained_values_orders_dates_and_breaks_at_unknown(self):
        spec = self.index_spec()
        result = self.service.create('alice', 'chat', 'chart', spec)
        entry, raw = self.service.download('alice', result['id'], session='chat')
        self.assertTrue(entry['filename'].endswith('.html'))
        self.assertEqual(entry['media_type'], 'text/html; charset=utf-8')
        html = raw.decode('utf-8')
        report = ReportReader(raw)
        self.assertFalse(set(report.tags) & {'script', 'iframe', 'object', 'form', 'link', 'img', 'base', 'embed'})
        self.assertIn("default-src 'none'", report.policy)
        for item in ('沪深300', '000300', '新浪财经', 'ev1', '数据可能过期 &lt;img', '&lt;script&gt;'):
            self.assertIn(item, html)
        self.assertEqual(report.cells[::2], ['2026-10-23', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'])
        self.assertEqual(report.cells[1::2], ['4120', '4101.2', '缺失', '4090.31', '4130.01'])
        self.assertEqual([len(line) for line in report.lines], [2, 2])
        first, last = report.lines
        self.assertLess(first[0][0], first[1][0])
        self.assertLess(first[0][1], first[1][1])
        self.assertGreater(last[0][1], last[1][1])
        self.assertAlmostEqual(first[1][0] - first[0][0], 3 * (last[1][0] - last[0][0]), delta=.1)
        _, notes = self.service.download('alice', result['id'], 'metadata')
        self.assertEqual(json.loads(notes)['sources']['ev1'], self.evidence)
        restarted = Deliverables(self.root, lambda *_: self.fail('重放不得重查行情'))
        self.assertEqual(restarted.create('alice', 'chat', 'chart', spec), result)
        with self.assertRaises(Invalid):
            restarted.download('alice', result['id'], session='other')

    def test_separate_index_reports_accept_both_provider_shapes_and_flat_series(self):
        spec = self.index_spec()
        source = dict(self.evidence, source='akshare.stock_zh_index_hist_csindex',
                      data={'index_code': '000905', 'index_name': '中证500</h2><img src=x>',
                            'records': [{'日期': '2026-10-29', '收盘': 5501.25},
                                        {'日期': '2026-10-28', '收盘': 5501.25}]})
        self.service.evidence = lambda *args: {'ev1': self.evidence, 'ev2': source}[args[-1]]
        result = self.service.create('alice', 'chat', 'two', {**spec, 'evidence_ids': ['ev1', 'ev2']})
        _, raw = self.service.download('alice', result['id'])
        report = ReportReader(raw)
        self.assertEqual(report.tags.count('figure'), 2)
        self.assertNotIn('img', report.tags)
        self.assertIn('中证指数', raw.decode())
        self.assertEqual(report.lines[-1][0][1], report.lines[-1][1][1])
        self.assertEqual(report.cells[-4:], ['2026-10-28', '5501.25', '2026-10-29', '5501.25'])

    def test_index_report_rejects_unverified_or_ambiguous_series_before_publication(self):
        spec = self.index_spec()
        valid = self.evidence['data']['records'][0]
        for extra in (dict(content_kind='model_analysis'), dict(tables=self.spec()['tables']),
                      dict(html='<p>raw</p>'), dict(evidence_ids=['foreign']), dict(evidence_ids=[])):
            with self.subTest(extra=extra), self.assertRaises(Invalid):
                self.service.create('alice', 'chat', 'bad', {**spec, **extra})
        for extra in (dict(tool_id='quote_history'), dict(status='empty'), dict(status='unavailable')):
            with self.subTest(extra=extra), patch.dict(self.evidence, extra), self.assertRaises(Invalid):
                self.service.create('alice', 'chat', 'bad', spec)
        for i, rows in enumerate(([], [valid], [valid, {**valid, 'close': 9}],
                     [valid, {'date': '2026-02-30', 'close': 1}],
                     [valid, {'date': '2026-10-28', 'index_code': '000905', 'close': 42}],
                     [valid, {'date': '2026-10-28', '日期': '2026-10-25', 'close': 42}],
                     [valid, {'date': '2026-10-28', 'close': 42, '收盘': 21}],
                     [valid, {'date': '2026-10-27', 'close': None}],
                     [valid, {'date': '2026-10-28', 'close': False}],
                     [valid, {'date': '2026-10-28', 'close': float('nan')}],
                     [valid, {'date': '2026-10-28', 'close': '<svg/onload=x>'}])):
            with self.subTest(rows=rows), self.assertRaises(Invalid):
                self.evidence['data']['records'] = rows
                self.service.create('alice', 'chat', f'bad-{i}', spec)
        self.assertEqual(list(self.root.rglob('manifest.json')), [])

    def test_almost_flat_index_never_collapses_the_chart_scale(self):
        spec = self.index_spec()
        self.evidence['data']['records'] = [{'date': '2026-10-29', 'close': 4000.0},
                                            {'date': '2026-10-28', 'close': 4000.0000000000005}]
        saved = self.service.create('alice', 'chat', 'flat', spec)
        report = ReportReader(self.service.download('alice', saved['id'])[1])
        self.assertEqual(report.cells[1::2], ['4000.0000000000005', '4000.0'])
        self.assertEqual(len(report.lines[0]), 2)

    def test_csv_encoding_injection_and_code(self):
        self.evidence['data']['rows'][0]['name'] = '=HYPERLINK("x")'
        result = self.service.create('alice', 'chat', 'csv', self.spec('csv'))
        _, raw = self.service.download('alice', result['id'])
        self.assertTrue(raw.startswith(b'\xef\xbb\xbf'))
        rows = list(csv.reader(io.StringIO(raw.decode('utf-8-sig'))))
        self.assertEqual(rows[1][:4], ["'000001", '\'=HYPERLINK("x")', '12.3', ''])
        self.assertIn('来源证据', rows[0])

    def test_replay_restart_collision_and_ownership(self):
        first = self.service.create('alice', 'chat', 'same', self.spec())
        restarted = Deliverables(self.root, lambda *_: self.fail('重放不得重新获取数据'))
        self.assertEqual(restarted.create('alice', 'chat', 'same', self.spec()), first)
        self.assertEqual(restarted.inspect('alice', 'chat', first['id']), first)
        with self.assertRaises(Invalid):
            restarted.create('alice', 'chat', 'same', {**self.spec(), 'title': '不同'})
        for user, session in [('bob', 'chat'), ('alice', 'other')]:
            with self.assertRaises(Invalid): restarted.inspect(user, session, first['id'])
        with self.assertRaises(Invalid): restarted.download('bob', first['id'])
        with self.assertRaises(Invalid): restarted.download('alice', '../business.sqlite')
        other = self.service.create('alice', 'chat', 'different', self.spec())
        self.assertNotEqual(other['id'], first['id'])

    def test_reject_forged_rows_sources_types_and_paths(self):
        cases = []
        forged = self.spec(); forged['tables'][0]['rows'] = [{'code': '999999'}]; cases.append(forged)
        foreign = self.spec(); foreign['evidence_ids'] = ['foreign']; cases.append(foreign)
        cases.append({**self.spec(), 'path': '/tmp/escape'})
        cases.append({**self.spec(), 'title': '../escape'})
        for i, spec in enumerate(cases):
            with self.assertRaises(Invalid): self.service.create('alice', 'chat', str(i), spec)
        self.evidence['data']['rows'][0]['price'] = 'unknown'
        with self.assertRaises(Invalid): self.service.create('alice', 'chat', 'bad-number', self.spec())

    def test_atomic_failure_and_file_missing_or_modified(self):
        with patch('huohuo.deliverables.service.render_file', side_effect=OSError('disk full')):
            with self.assertRaises(OSError): self.service.create('alice', 'chat', 'fail', self.spec())
        self.assertEqual(list(self.root.rglob('manifest.json')), [])
        result = self.service.create('alice', 'chat', 'good', self.spec())
        path = Path(result['file_path'])
        path.write_bytes(b'changed')
        with self.assertRaises(Invalid): self.service.download('alice', result['id'])
        path.unlink()
        with self.assertRaises(Invalid): self.service.download('alice', result['id'])

    def test_model_table_is_labelled_and_formula_is_literal(self):
        from openpyxl import load_workbook
        spec = {'format': 'xlsx', 'title': '分析摘要', 'content_kind': 'model_analysis',
                'evidence_ids': ['ev1'], 'limitations': '模型整理，需核对', 'tables': [
                    {'name': '摘要', 'columns': [{'key': 'text', 'label': '判断', 'type': 'text'}],
                     'rows': [{'text': '=1+1'}, {'text': None}]}]}
        r = self.service.create('alice', 'chat', 'analysis', spec)
        _, raw = self.service.download('alice', r['id'])
        ws = load_workbook(io.BytesIO(raw))['摘要']
        self.assertEqual(ws['A2'].value, '=1+1')
        self.assertEqual(ws['A2'].data_type, 's')
        meta, raw = self.service.download('alice', r['id'], 'metadata')
        self.assertEqual(json.loads(raw)['content_kind'], 'model_analysis')
        self.assertEqual(meta['filename'], '交付说明.json')

    def test_empty_multisheet_headers_types_and_limits(self):
        from openpyxl import load_workbook
        self.evidence['status'] = 'empty'
        self.evidence['data']['rows'] = []
        spec = self.spec()
        second = {**spec['tables'][0], 'name': '空结果'}
        spec['tables'].append(second)
        spec['tables'][0]['columns'][0]['label'] = '=1+1'
        result = self.service.create('alice', 'chat', 'empty', spec)
        _, raw = self.service.download('alice', result['id'])
        wb = load_workbook(io.BytesIO(raw))
        self.assertEqual(wb.sheetnames, ['数据', '空结果', '交付说明'])
        self.assertEqual(wb['数据']['A1'].data_type, 's')
        self.assertEqual(wb['数据'].max_row, 1)
        with self.assertRaises(Invalid):
            self.service.create('alice', 'chat', 'two-csv', {**spec, 'format': 'csv'})
        spec['tables'] = [second] * 7
        with self.assertRaises(Invalid): self.service.create('alice', 'chat', 'seven', spec)

    def test_staging_failure_symlink_and_concurrent_replay(self):
        from concurrent.futures import ThreadPoolExecutor
        with patch('huohuo.deliverables.service.os.fsync', side_effect=OSError('disk full')):
            with self.assertRaises(OSError): self.service.create('alice', 'chat', 'write-fail', self.spec())
        self.assertEqual(list(self.root.rglob('manifest.json')), [])
        self.assertEqual(list((self.root / '.huohuo-deliverables').iterdir()), [])
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.service.create('alice', 'chat', 'race', self.spec()), range(2)))
        self.assertEqual(results[0], results[1])
        self.assertEqual(self.service.by_call('alice', 'chat', 'race'), results[0])
        path = Path(results[0]['file_path'])
        outside = Path(self.tmp.name) / 'outside'
        outside.write_bytes(b'private')
        path.unlink(); path.symlink_to(outside)
        with self.assertRaises(Invalid): self.service.download('alice', results[0]['id'])

    def test_published_but_unacknowledged_is_reconcilable_and_metadata_is_required(self):
        import os
        if os.name != 'posix':
            self.skipTest('仅 POSIX 执行目录 fsync 故障注入')
        sync = os.fsync
        calls = []
        def uncertain(descriptor):
            calls.append(descriptor)
            if len(calls) == 4:
                raise OSError('directory acknowledgement lost')
            sync(descriptor)
        with patch('huohuo.deliverables.service.os.fsync', side_effect=uncertain):
            with self.assertRaises(OSError): self.service.create('alice', 'chat', 'uncertain', self.spec())
        result = self.service.by_call('alice', 'chat', 'uncertain')
        Path(result['metadata_path']).unlink()
        with self.assertRaises(Invalid): self.service.create('alice', 'chat', 'uncertain', self.spec())


if __name__ == '__main__':
    unittest.main()
