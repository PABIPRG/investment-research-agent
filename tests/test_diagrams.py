"""从真实成果入口读取独立图和 HTML 内嵌图，仅使用合成来源。"""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from huohuo.contracts import Invalid
from huohuo.deliverables.service import Deliverables


def example(layout='industry_chain'):
    return {
        'type': 'diagram', 'layout': layout, 'origin': 'model_analysis',
        'nodes': [
            {'id': 'a', 'label': '光源', 'detail': '激光器与驱动', 'group': '上游', 'evidence_id': 'e1'},
            {'id': 'b', 'label': '光引擎', 'group': '中游'},
            {'id': 'c', 'label': '系统集成', 'group': '下游'},
        ],
        'edges': [
            {'from': 'a', 'to': 'b', 'label': '供给', 'evidence_id': 'e1'},
            {'from': 'b', 'to': 'c', 'label': '封装与适配', 'inferred': True},
        ],
    }


class Diagrams(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)

        def evidence(user, session, eid):
            if (user, session, eid) != ('alice', 's', 'e1'):
                raise Invalid('证据不可用')
            return {'status': 'partial', 'tool_id': 'industry_chain_lookup', 'source': '合成来源 <样本>',
                    'fetched_at': '2026-12-24T00:00:00Z', 'data_as_of': '2025-06-30',
                    'warnings': ['缺少部分记录'], 'data': {}}

        self.service = Deliverables(self.base, evidence)

    def spec(self, block=None, **changes):
        return {**dict(format='svg', title='CPO 产业链', content_kind='report', evidence_ids=['e1'],
                       limitations='只作演示，无法确认供货金额', blocks=[block or example()]), **changes}

    def render(self, block=None, call='diagram', **changes):
        spec = self.spec(block, **changes)
        receipt = self.service.create('alice', 's', call, spec)
        self.assertEqual(self.service.by_call('alice', 's', call), receipt)
        self.assertEqual(self.service.create('alice', 's', call, spec), receipt)
        entry, raw = self.service.download('alice', receipt['id'])
        self.assertEqual(entry['sha256'], sha256(raw).hexdigest())
        self.assertTrue(entry['filename'].endswith('.' + spec['format']))
        notes = json.loads(self.service.download('alice', receipt['id'], 'metadata')[1])
        self.assertEqual(notes['blocks'], spec['blocks'])
        return entry, raw.decode()

    def test_standalone_editable_svg_and_provenance(self):
        entry, data = self.render()
        self.assertEqual(entry['media_type'].split(';')[0], 'image/svg+xml')
        doc = ET.fromstring(data)
        self.assertEqual(doc.tag, '{http://www.w3.org/2000/svg}svg')
        self.assertTrue(doc.get('viewBox'))
        for expected in ['CPO 产业链', '光源', '激光器与驱动', '光引擎', '系统集成', '上游', '中游', '下游',
                         '供给', '封装与适配', '推断', '合成来源 <样本>', '缺少部分记录', '模型分析', '只作演示',
                         '记录时间 · 2026-12-24 08:00', '数据时点 2025-06-30']:
            self.assertIn(expected, ''.join(doc.itertext()))
        self.assertTrue(doc.findall('.//{*}text'))
        self.assertEqual(len(doc.findall('.//*[@marker-end]')), 2)
        self.assertNotRegex(data, r'<(?:script|foreignObject|image|a|style)\b|(?:xlink:)?href=|\son\w+=')

    def test_branch_loop_and_disconnected_relation(self):
        graph = example('flowchart')
        for node, shape in zip(graph['nodes'], ['terminal', 'decision', 'step']):
            node.pop('group')
            node.update(shape=shape)
        graph['edges'] += [{'from': 'b', 'to': 'a', 'label': '否，返回复核'}]
        _, data = self.render(graph)
        self.assertIn('否，返回复核', ''.join(ET.fromstring(data).itertext()))
        self.assertEqual(len(ET.fromstring(data).findall('.//*[@marker-end]')), 3)
        graph = example('relationship')
        graph['nodes'].append({'id': 'other', 'label': '尚无关联'})
        graph['edges'].append({'from': 'c', 'to': 'a', 'label': '回溯', 'inferred': True})
        _, data = self.render(graph, 'related')
        self.assertIn('尚无关联', ''.join(ET.fromstring(data).itertext()))

    def test_crossed_edges_are_not_an_ambiguous_join(self):
        for layout in ('relationship', 'flowchart'):
            graph = {'type': 'diagram', 'layout': layout, 'origin': 'model_analysis',
                     'nodes': [{'id': k, 'label': k} for k in 'ABCD'],
                     'edges': [{'from': 'A', 'to': 'D'}, {'from': 'B', 'to': 'C'}]}
            _, data = self.render(graph, call=layout, evidence_ids=[])
            root = ET.fromstring(data)
            labels = [n.text for n in root.findall('.//{*}text')]
            self.assertIn('A → D', labels)
            self.assertIn('B → C', labels)
            self.assertNotIn('A → C', labels)
            self.assertNotIn('B → D', labels)
            graph['edges'].extend([{'from': 'A', 'to': 'C'}, {'from': 'B', 'to': 'D'}])
            _, data = self.render(graph, call=layout + '-all', evidence_ids=[])
            paths = [n.get('points').split() for n in ET.fromstring(data).findall('.//*[@marker-end]')]
            self.assertEqual(len(set(path[0] for path in paths)), 4)
            self.assertEqual(len(set(path[-1] for path in paths)), 4)

    def test_standalone_numeric_categories_keep_label_unit_and_spacing(self):
        table = {'name': '敏感性', 'origin': 'model_analysis',
                 'columns': [{'key': 'x', 'label': '原油价格', 'type': 'number', 'unit': '美元/桶'},
                             {'key': 'y', 'label': '成本', 'type': 'number', 'unit': '元'}],
                 'rows': [{'x': x, 'y': y} for x, y in [(60, 11), (61, 12), (100, 21)]]}
        block = dict(type='line', table='敏感性', x='x', y=['y'])
        for fmt in ('svg', 'html'):
            _, data = self.render(block, call=fmt, tables=[table], evidence_ids=[], format=fmt)
            self.assertIn('原油价格（美元/桶）', data)
            self.assertIn('按类别等距', data)

    def test_inline_diagrams_have_distinct_ids_and_do_not_need_external_resources(self):
        graph = example()
        user = dict(example(), origin='user_provided', source_text='原始访谈 <材料>')
        blocks = [graph, {'type': 'paragraph', 'origin': 'model_analysis', 'text': '分析段落'}, user]
        _, data = self.render(format='html', blocks=blocks)
        self.assertEqual(data.count('<svg'), 2)
        self.assertIn('原始访谈 &lt;材料&gt;', data)
        self.assertLess(data.index('光源'), data.index('分析段落'))
        ids = re.findall(r' id="([^"]+)"', data)
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(set(re.findall(r'url\(#([^)]+)\)', data)).issubset(ids))
        self.assertNotRegex(data, r'<(?:script|iframe|img|object|link)\b')

    def test_empty_ambiguous_invalid_and_unsafe_graphs_fail_before_publication(self):
        graph = example()
        a, b, c = graph['nodes']
        edge = graph['edges'][0]
        bad = [
            {'layout': 'script'}, {'nodes': []}, {'nodes': [a, b, c, a]}, {'nodes': [dict(a, label=' '), b, c]},
            {'nodes': [dict(a, shape='html'), b, c]}, {'nodes': [dict(a, label='x\x00'), b, c]},
            {'nodes': [dict(a, label='测' * 2000), b, c]}, {'nodes': [dict(a, href='file:///secret'), b, c]},
            {'nodes': [dict(a, id=str(i)) for i in range(500)]}, {'edges': [dict(edge, to='unknown')]},
            {'edges': [dict(edge, to='a')]}, {'edges': [dict(edge, evidence_id='e2')]},
            {'edges': [dict(edge, inferred='true')]}, {'origin': 'evidence'}, {'origin': 'user_provided'},
            {'source_text': '伪造用户原文'}, {'html': '<script>'}, {'edges': 'abc'},
        ]
        invalid = [self.spec(dict(graph, **change)) for change in bad]
        invalid += [self.spec(blocks=[graph, graph]), self.spec(blocks=[]), self.spec(content_kind='evidence'),
                    self.spec(blocks=[{'type': 'paragraph', 'origin': 'model_analysis', 'text': 'a'}]),
                    self.spec(evidence_ids=[]), self.spec(evidence_ids=['e2']), self.spec(format='xlsx')]
        for i, spec in enumerate(invalid):
            with self.subTest(case=i), self.assertRaises(Invalid):
                self.service.create('alice', 's', str(i), spec)
        self.assertFalse(list(self.base.rglob('manifest.json')))

    def test_hostile_labels_are_text_and_cannot_set_xml_attributes(self):
        graph = deepcopy(example())
        attack = '</text><image href="evil"/><script>A & B'
        graph['nodes'][0]['label'] = attack
        graph['edges'][0]['label'] = '<img onload="a">'
        _, data = self.render(graph)
        root = ET.fromstring(data)
        self.assertIn(attack, ''.join(root.itertext()))
        self.assertIn('<img onload="a">', ''.join(root.itertext()))
        for element in root.iter():
            self.assertNotIn(element.tag.split('}')[-1], ['script', 'img', 'image', 'a', 'use', 'foreignObject'])
            self.assertFalse(any(a.startswith('on') or 'href' in a for a in element.attrib))

    def test_standalone_plot_uses_same_validated_values_as_report(self):
        table = {'name': '区域', 'origin': 'model_analysis',
                 'columns': [{'key': 'area', 'label': '区域', 'type': 'text'},
                             {'key': 'growth', 'label': '增幅', 'type': 'percent'}],
                 'rows': [{'area': '一', 'growth': .08}, {'area': '二', 'growth': None},
                          {'area': '三', 'growth': -.03}, {'area': '四', 'growth': 0}]}
        for kind in ('line', 'bar'):
            chart = dict(type=kind, table='区域', x='area', y=['growth'])
            _, svg = self.render(chart, call=kind, tables=[table], evidence_ids=[])
            self.assertIn('增幅', ''.join(ET.fromstring(svg).itertext()))
            self.assertIn('缺失', svg)
            self.assertIn('%', svg)
            with self.assertRaises(Invalid):
                self.render(dict(chart, y=['missing']), call=kind + '-bad', tables=[table], evidence_ids=[])
