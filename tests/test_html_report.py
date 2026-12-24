"""通用 HTML 报告覆盖真实成果服务、文件和来源投影，只替换证据读取。"""
from base64 import b64encode
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest

from huohuo.contracts import Invalid
from huohuo.deliverables.service import Deliverables
from test_deliverables import ReportReader


class ReportTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.workspace = Path(tmp.name)
        self.source = {
            'status': 'ok', 'tool_id': 'financials_lookup', 'source': '合成月报',
            'fetched_at': '2026-10-26T08:12:00Z', 'warnings': ['仅有摘要 <script>'],
            'data': {'summary': '出货量符合预期。', 'records': [
                {'day': '2026-10-26', 'sales': 34.5, 'cost': 24},
                {'day': '2026-10-21', 'sales': -6, 'cost': 20},
                {'day': '2026-10-22', 'sales': 12, 'cost': 21},
                {'day': '2026-10-23', 'sales': None, 'cost': 22},
            ]},
        }

        def evidence(user, session, eid):
            if (user, session, eid) != ('alice', 'chat', 'ev1'):
                raise Invalid('不可用证据')
            return self.source

        self.service = Deliverables(self.workspace, evidence)
        self.master = dict(name='月报', origin='evidence', evidence_id='ev1', records_path=['data', 'records'],
                           columns=[dict(key='day', label='日期', type='date'),
                                    dict(key='sales', label='收入', type='number', unit='万元'),
                                    dict(key='cost', label='成本', type='number', unit='万元')])
        self.user = dict(name='目标', origin='user_provided', source_text='东区 8%，西区 -3%，北区 0%，南区缺失',
                         columns=[dict(key='region', label='地区', type='text'),
                                  dict(key='ratio', label='比例', type='percent')],
                         rows=[dict(region='东区', ratio=.08), dict(region='西区', ratio=-.03),
                               dict(region='北区', ratio=0), dict(region='南区', ratio=None)])
        self.line = dict(type='line', table='月报', x='day', y=['sales', 'cost'])
        self.bars = dict(type='bar', table='目标', x='region', y=['ratio'])

    def spec(self, blocks, tables=None, ids=None):
        return dict(format='html', title='经营复盘', content_kind='report', limitations='仅限合成验收',
                    evidence_ids=ids or [], tables=tables or [], blocks=blocks)

    def render(self, spec, call='report'):
        file = self.service.create('alice', 'chat', call, spec)
        _, raw = self.service.download('alice', file['id'])
        _, notes = self.service.download('alice', file['id'], 'metadata')
        return raw.decode(), json.loads(notes), ReportReader(raw)

    def test_text_only_does_not_need_market_data_or_executable_markup(self):
        spec = self.spec([dict(type='paragraph', title='方法', origin='model_analysis',
                               text='只读小结\n</p><script>1</script><a href="x">资料</a>'),
                          dict(type='paragraph', origin='user_provided', text='保留原话。')])
        spec.pop('tables')
        body, notes, report = self.render(spec)
        self.assertIn('保留原话。', body)
        self.assertIn('模型分析', body)
        self.assertIn('用户提供', body)
        self.assertNotIn('指数', body)
        self.assertNotIn('交易日', body)
        self.assertFalse(set(report.tags) & {'table', 'svg', 'script', 'a', 'iframe', 'img', 'form', 'link'})
        self.assertIn('&lt;script&gt;', body)
        style = re.search(r'<style>(.*?)</style>', body, re.S).group(1)
        self.assertIn('sha256-' + b64encode(sha256(style.encode()).digest()).decode(), report.policy)
        self.assertIn("script-src 'none'", report.policy)
        self.assertEqual(notes['sources'], {})
        self.assertEqual(notes['blocks'], spec['blocks'])
        self.assertEqual(self.render(spec)[0], body)
        with self.assertRaises(Invalid):
            self.render(dict(spec, title='不同内容'))

    def test_mix_projects_verified_rows_metrics_multiline_and_categorical_bars(self):
        spec = self.spec([
            dict(type='paragraph', title='关键事项', origin='evidence', evidence_id='ev1',
                 field_path=['data', 'summary']),
            dict(type='metrics', title='期末指标', table='月报', row=0, columns=['sales', 'cost']),
            dict(self.line, title='收入与成本'), dict(self.bars, title='区域变化'),
            dict(type='paragraph', title='解读', text='关注样本范围。', origin='model_analysis'),
            dict(type='table', table='月报'), dict(type='table', table='目标'),
        ], [self.master, self.user], ['ev1'])
        original = deepcopy(self.source)
        body, notes, report = self.render(spec)
        self.assertEqual(self.source, original)
        self.assertEqual(notes['sources'], {'ev1': original})
        self.assertEqual([t['origin'] for t in notes['tables']], ['evidence', 'user_provided'])
        self.assertEqual(notes['tables'][1]['rows'], self.user['rows'])
        self.assertEqual(notes['blocks'], spec['blocks'])
        self.assertEqual(report.tags.count('figure'), 2)
        self.assertEqual(report.tags.count('table'), 2)
        self.assertEqual(report.tags.count('dd'), 2)
        self.assertEqual(sorted(map(len, report.lines)), [2, 2, 4])
        self.assertEqual(next(line for line in report.lines if len(line) == 4)[1][0], 200)
        self.assertLess(body.index('出货量符合预期。'), body.index('期末指标'))
        self.assertLess(body.index('区域变化'), body.index('关注样本范围。'))
        for item in ('合成月报', '2026-10-26 16:12', '仅有摘要 &lt;script&gt;', '原始数据', 'ev1',
                     '用户提供', self.user['source_text'], '未逐值核验', '模型分析', '34.5', '万元'):
            self.assertIn(item, body)
        self.assertEqual(report.cells[-8:], ['东区', '8%', '西区', '-3%', '北区', '0%', '南区', '缺失'])

    def test_model_analysis_can_supply_an_unverified_table_without_evidence(self):
        table = dict(self.user, origin='model_analysis')
        table.pop('source_text')
        spec = self.spec([self.bars, dict(type='table', table='目标')], [table])
        body, _, report = self.render(spec)
        self.assertIn('模型分析', body)
        self.assertNotIn('原始数据', body)
        self.assertEqual(report.tags.count('rect'), 3)
        self.assertEqual(report.cells[-1], '缺失')
        for index, ratio in enumerate((0, -.01, .02)):
            table['rows'] = [dict(region='唯一分类', ratio=ratio)]
            _, _, one = self.render(spec, 'one-' + str(index))
            self.assertEqual(one.tags.count('rect'), 1)

    def test_scalar_evidence_and_partial_warnings_do_not_become_full_coverage(self):
        self.source = dict(status='partial', values={'price': '12.34'}, observed_at='2026-10-25T04:10:00Z',
                           source='报价', limitations=['覆盖不全'], cache_hit=True)
        table = dict(self.master, records_path=['values'],
                     columns=[dict(key='price', label='价格', type='text', unit='元')])
        body, _, _ = self.render(self.spec([dict(type='metrics', table='月报', row=0, columns=['price'])],
                                           [table], ['ev1']))
        for item in ('12.34', '报价', '2026-10-25 12:10', '部分', '缓存', '覆盖不全'):
            self.assertIn(item, body)
        self.source.pop('cache_hit')
        for cache in ('fresh', 'stale'):
            self.source['cache'] = cache
            body, _, _ = self.render(self.spec([dict(type='table', table='月报')], [table], ['ev1']), cache)
            self.assertIn('缓存数据', body)
            self.assertEqual('数据可能已过期' in body, cache == 'stale')

    def test_report_refuses_unknown_references_mixed_origins_and_unsafe_fields_atomically(self):
        paragraph = dict(type='paragraph', origin='model_analysis', text='说明')
        table = dict(type='table', table='月报')
        cases = [self.spec([]), self.spec([paragraph] * 25), self.spec([dict(paragraph, html='raw')]),
                 self.spec([dict(paragraph, origin='evidence')], ids=['ev1']),
                 self.spec([dict(paragraph, origin='untrusted')]), self.spec([dict(paragraph, text=' ')]),
                 self.spec([dict(type='paragraph', origin='evidence', evidence_id='ev1',
                                 field_path=['source'])], ids=['ev1']),
                 self.spec([dict(type='paragraph', origin='evidence', evidence_id='other',
                                 field_path=['data', 'summary'])], ids=['ev1']),
                 self.spec([dict(type='script', text='unsafe')]), self.spec([table]),
                 self.spec([self.bars], [dict(self.user, source_text='')]),
                 self.spec([self.bars], [dict(self.user, evidence_id='ev1')], ['ev1']),
                 self.spec([self.line], [dict(self.master, rows=[])], ['ev1']),
                 self.spec([self.line], [dict(self.master, records_path=[])], ['ev1']),
                 self.spec([table], [dict(self.master, origin='model_analysis')], ['ev1']),
                 self.spec([paragraph], [self.master], ['ev1']),
                 self.spec([table], [self.master], ['other']),
                 self.spec([table], [self.master], ['ev1', 'ev1']),
                 self.spec([dict(type='metrics', table='月报', row=True, columns=['cost'])], [self.master], ['ev1']),
                 self.spec([dict(type='metrics', table='月报', row=4, columns=['cost'])], [self.master], ['ev1']),
                 self.spec([dict(self.line, table='不存在')], [self.master], ['ev1']),
                 self.spec([dict(self.line, y=['sales', 'sales'])], [self.master], ['ev1']),
                 self.spec([dict(self.line, y=['day'])], [self.master], ['ev1']),
                 self.spec([dict(self.line, y=['missing'])], [self.master], ['ev1']),
                 self.spec([dict(self.line, x='cost', y=['cost'])], [self.master], ['ev1']),
                 self.spec([dict(self.line, source_text='注入')], [self.master], ['ev1']),
                 dict(self.spec([paragraph]), format='json'),
                 dict(self.spec([paragraph]), content_kind='model_analysis', format='xlsx')]
        for spec in cases:
            with self.subTest(spec=spec), self.assertRaises(Invalid):
                self.render(spec)
        self.assertFalse(list(self.workspace.rglob('manifest.json')))

    def test_reject_invalid_geometry_and_labels_instead_of_inventing_data(self):
        cases = []
        for key, value in (('unit', '美元'), ('type', 'percent')):
            table = deepcopy(self.master)
            table['columns'][2][key] = value
            cases.append(self.spec([self.line], [table], ['ev1']))
        for rows in ([], [dict(region='同名', ratio=1)] * 2, [dict(region='全空', ratio=None)],
                     [dict(region=None, ratio=1)], [dict(region=' ', ratio=.08)]):
            cases.append(self.spec([self.bars], [dict(self.user, rows=rows)]))
        cases.append(self.spec([dict(self.bars, type='line')], [dict(self.user, rows=self.user['rows'][:1])]))
        for spec in cases:
            with self.subTest(spec=spec), self.assertRaises(Invalid):
                self.render(spec)
        self.source['data']['records'][1]['day'] = '2026-10-26'
        with self.assertRaises(Invalid):
            self.render(self.spec([self.line], [self.master], ['ev1']))
        self.assertFalse(list(self.workspace.rglob('manifest.json')))

    def test_calendar_alias_and_repeated_oversized_labels_are_refused_early(self):
        self.source['data']['records'] = [dict(day=day, sales=n, cost=0)
                                           for n, day in enumerate(('2026-01-01', '2026-W01-4'))]
        with self.assertRaises(Invalid):
            self.render(self.spec([self.line], [self.master], ['ev1']))
        self.user['rows'][0]['region'] = "'" * 16000
        with self.assertRaises(Invalid):
            self.render(self.spec([self.bars] * 24, [self.user]))
        self.assertFalse(list(self.workspace.rglob('manifest.json')))

    def test_small_values_have_separate_positions_and_invalid_text_fails_cleanly(self):
        self.user['rows'] = [dict(region='甲', ratio=1e-7), dict(region='乙', ratio=4e-7)]
        spec = self.spec([self.bars, dict(self.bars, type='line')], [self.user])
        body, _, report = self.render(spec)
        self.assertGreater(abs(report.lines[0][0][1] - report.lines[0][1][1]), 100)
        heights = [float(v) for v in re.findall(r'<rect [^>]+height="([^"]+)"', body)]
        self.assertGreater(min(heights), 0)
        self.assertAlmostEqual(heights[1] / heights[0], 4)
        with self.assertRaises(Invalid):
            self.render(self.spec([dict(type='paragraph', origin='model_analysis', text='\ud800')]), 'bad')

    def test_invalid_call_identity_is_rejected_consistently_before_storage(self):
        spec = self.spec([dict(type='paragraph', origin='model_analysis', text='纯文字')])
        for pos in range(3):
            identity = ['alice', 'chat', 'report']
            identity[pos] = '\ud800'
            with self.subTest(pos=pos), self.assertRaises(Invalid):
                self.service.create(*identity, spec)
            with self.subTest(pos=pos), self.assertRaises(Invalid):
                self.service.by_call(*identity)
        self.assertFalse(self.service.root.exists())

    def test_query_echo_is_not_an_original_observation_and_pct_is_not_scaled_twice(self):
        self.source.update(tool_id='fund_lookup', data={'name': '模型查询词', 'records': [{'基金代码': '510300'}]})
        paragraph = dict(type='paragraph', origin='evidence', evidence_id='ev1', field_path=['data', 'name'])
        with self.assertRaises(Invalid):
            self.render(self.spec([paragraph], ids=['ev1']))
        table = dict(self.master, records_path=['data'], columns=[dict(key='name', label='基金名称', type='text')])
        block = dict(type='table', table='月报')
        with self.assertRaises(Invalid):
            self.render(self.spec([block], [table], ['ev1']))
        self.source.update(tool_id='index_performance_lookup', data={'summary': {'change_pct': 8.0}})
        table.update(records_path=['data', 'summary'], columns=[dict(key='change_pct', label='涨跌幅', type='percent')])
        with self.assertRaises(Invalid):
            self.render(self.spec([block], [table], ['ev1']))
        table['columns'][0].update(type='number', unit='%')
        body, _, report = self.render(self.spec([block], [table], ['ev1']))
        self.assertEqual(report.cells, ['8.0'])
        self.assertNotIn('800%', body)

    def test_mixed_report_keeps_index_identity_and_date_consistency_checks(self):
        rows = [{'date': '2026-10-22T00:00:00', 'close': 102}, {'date': '2026-10-21', 'close': 100}]
        self.source.update(tool_id='index_performance_lookup', data={
            'index_code': '000300', 'index_name': '沪深300', 'records': rows,
        })
        table = dict(self.master, columns=[dict(key='date', label='日期', type='date'),
                                           dict(key='close', label='收盘', type='number', unit='点')])
        line = dict(self.line, x='date', y=['close'])
        spec = self.spec([line, dict(type='paragraph', origin='model_analysis', text='合成走势')], [table], ['ev1'])
        _, notes, report = self.render(spec)
        self.assertEqual(report.cells, ['2026-10-22', '102', '2026-10-21', '100'])
        self.assertEqual(notes['sources']['ev1']['data']['records'][0]['date'], '2026-10-22T00:00:00')
        for extra in ({'收盘': 999}, {'指数代码': '000905'}, {'日期': '2026-10-23'}):
            self.source['data']['records'] = [dict(rows[0], **extra), rows[1]]
            with self.assertRaises(Invalid):
                self.render(spec, 'bad')

    def test_index_closing_points_cannot_be_rescaled_or_marked_as_percent(self):
        for key in ('close', '收盘', '收盘价'):
            rows = [{'date': '2026-10-21', key: 100}, {'date': '2026-10-22', key: 101}]
            self.source.update(tool_id='index_performance_lookup', data={'index_code': '000300', 'records': rows})
            line = dict(self.line, x='date', y=[key])
            for kind in ('percent', 'number'):
                table = dict(self.master, columns=[dict(key='date', label='日期', type='date'),
                                                   dict(key=key, label='收盘', type=kind, unit='%')])
                with self.subTest(key=key, kind=kind), self.assertRaises(Invalid):
                    self.render(self.spec([line], [table], ['ev1']), key + kind)
        self.assertFalse(list(self.workspace.rglob('manifest.json')))

    def test_escapes_table_source_labels_and_categories(self):
        hostile = '</text><img src=x onerror="fail"><script>1</script>'
        self.user['source_text'] = hostile
        self.user['columns'][1]['label'] = hostile
        self.user['rows'][0]['region'] = hostile
        body, _, report = self.render(self.spec([dict(self.bars, title=hostile)], [self.user]))
        self.assertIn('&lt;img', body)
        self.assertFalse(set(report.tags) & {'script', 'img', 'a', 'link', 'foreignObject', 'form', 'iframe'})
        self.assertNotIn(hostile, body)
