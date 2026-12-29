# -*- coding: utf-8 -*-
"""V1.5 Phase 1 Track A A2 集成回归：策略插件 × 验证/计算/影子/工作流/服务/HTTP。

零网络：行情全部为显式注入的合成样本，HTTP 仅走 loopback。
覆盖：插件创建策略、回测/影子全链路、版本升级冻结、卸载引用保护、停用拦截、
成交量核验门禁、内置 legacy 包 ID 100% 对齐、动态资产池零回归、Fail-Closed 与 6 个插件 HTTP 端点。
"""

import base64
import io
import json
import math
import tempfile
import threading
import unittest
import zipfile
from datetime import date, datetime, timezone, timedelta
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler

from huohuo.contracts import Invalid
from huohuo.execution import Conflict, Repository, digest
from huohuo.mandates import Mandates
from huohuo.server import Service
from huohuo.strategies.service import Strategies
from huohuo.strategies.storage import Documents
from huohuo.strategies.validation import (
    TIER1_RULE_SEMANTICS_VERSION,
    check_scope,
    definition,
)
from huohuo.strategies.plugins import (
    LEGACY_KIND_TO_PACKAGE_ID,
    compute_manifest_checksum,
    get_builtin_manifest,
    parse_hhstrat_zip,
)
from huohuo.research_entities.security_identity import normalize
from huohuo.research_entities.security_search import reset_cache, search
from huohuo.research_entities.toolbox.context import ToolUnavailable

TIMING = 'evaluate_at_close_execute_next_open'
MANIFEST_NAME = 'huohuo-strategy.manifest.json'
PACKAGE_ID = 'community.demo.ma_atr'
BACKTEST_WINDOW = {'start_date': '2025-01-01', 'end_date': '2025-09-30'}


def bars(count=400, start='2025-01-01'):
    """确定性合成行情（与 test_strategy_domain 同型），不是市场数据。"""
    first = date.fromisoformat(start)
    result = []
    for i in range(count):
        price = 20 + i * 0.015 + 4 * math.sin(i / 7)
        result.append({'date': (first + timedelta(days=i)).isoformat(),
                       'open': price, 'high': price + 1, 'low': price - 1,
                       'close': price + 0.2, 'volume': 100000 + i})
    return result


def response(item, rows, **extra):
    """严格 v2 受控行情响应；字段与 collect 的身份/元数据门禁对齐。"""
    value = {'records': rows, 'source': 'synthetic:plugin-integration', 'provider': 'synthetic',
             'endpoint': 'fixture', 'source_symbol': item['instrument_key'],
             'instrument_key': item['instrument_key'], 'price_type': 'exchange_ohlcv',
             'frequency': 'daily', 'currency': 'CNY', 'timezone': 'Asia/Shanghai',
             'calendar': item['identifiers']['exchange'], 'adjustment': 'qfq',
             'normalization_version': 'synthetic-v1', 'data_mode': 'controlled',
             'volume_unit': '份', 'volume_verified': True, 'volume_unit_evidence': 'fixture contract'}
    value.update(extra)
    return value


def plugin_manifest(package_id=PACKAGE_ID, version='1.0.0', **overrides):
    """双均线 + ATR 跟踪止损的 Tier 1 声明式测试包（受控合成回归用）。"""
    manifest = {
        'manifest_version': '1.0',
        'package_id': package_id,
        'version': version,
        'display_name': '双均线ATR止损',
        'summary': '快均线高于慢均线持多；收盘跌破入场后最高价减N倍ATR离场；受控合成回归用。',
        'author': {'name': 'plugin-integration'},
        'license': 'Apache-2.0',
        'tier': 'tier1_declarative',
        'risk_tags': ['trend_following', 'long_only'],
        'supported_asset_classes': ['cn_a_share'],
        'universe_mode': 'fixed_basket',
        'data_requirements': {
            'frequency': '1d',
            'fields': ['open', 'high', 'low', 'close'],
            'requires_volume_verified': False,
            'min_warmup_bars': 20,
            'adjustment': 'qfq',
        },
        'params_schema': {
            'type': 'object',
            'additionalProperties': False,
            'properties': {
                'fast': {'type': 'integer', 'default': 5, 'minimum': 2, 'maximum': 30, 'title': '快均线天数'},
                'slow': {'type': 'integer', 'default': 20, 'minimum': 5, 'maximum': 120, 'title': '慢均线天数'},
                'atr_n': {'type': 'integer', 'default': 14, 'minimum': 2, 'maximum': 60, 'title': 'ATR周期'},
                'atr_k': {'type': 'number', 'default': 2.0, 'minimum': 0.5, 'maximum': 5.0, 'title': 'ATR倍数'},
            },
            'cross_constraints': [{'op': 'lt', 'left': 'fast', 'right': 'slow',
                                   'message': '快均线天数必须小于慢均线天数'}],
        },
        'ir_spec': {
            'indicators': {
                'ma_fast': 'SMA(close, $fast)',
                'ma_slow': 'SMA(close, $slow)',
                'atr': 'ATR(high, low, close, $atr_n)',
            },
            'entry': 'ma_fast > ma_slow',
            'exit': 'close < HIGH_SINCE_ENTRY - $atr_k * atr',
            'timing': TIMING,
        },
        'disclaimer': '研究与历史模拟模板，不构成投资建议或收益承诺。',
    }
    manifest.update(overrides)
    return manifest


def volume_gate_manifest(package_id='community.demo.volume_gate', version='1.0.0'):
    """requires_volume_verified=True 的测试包：量未核验时必须被拦截。"""
    return plugin_manifest(
        package_id=package_id, version=version,
        display_name='放量突破测试',
        summary='收盘突破近期高点且成交量放大入场；受控合成回归用。',
        data_requirements={
            'frequency': '1d', 'fields': ['open', 'high', 'low', 'close', 'volume'],
            'requires_volume_verified': True, 'min_warmup_bars': 20, 'adjustment': 'qfq',
        },
        params_schema={
            'type': 'object', 'additionalProperties': False,
            'properties': {'n': {'type': 'integer', 'default': 20, 'minimum': 5,
                                 'maximum': 120, 'title': '观察天数'}},
        },
        ir_spec={
            'indicators': {'upper': 'MAX(close, $n)'},
            'entry': 'close > upper AND volume > 100000',
            'timing': TIMING,
        },
    )


def build_zip(manifest):
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False))
    return buffer.getvalue()


def seed_securities():
    reset_cache()
    for code in ('600519', '000001'):
        search(code, loader=lambda: [{'code': '600519', 'name': '贵州茅台'},
                                      {'code': '000001', 'name': '平安银行'}])


STOCK = {'code': '600519', 'name': '贵州茅台'}


def http_create_payload():
    return {'name': 'HTTP插件策略', 'plugin': {'package_id': PACKAGE_ID},
            'params': {'fast': 5, 'slow': 20}, 'securities': [dict(STOCK)],
            'rationale': '用于受控测试的合成假设，不代表投资建议', 'direction': '利好',
            'auto_apply_evolution': False}


class PluginFlowTests(unittest.TestCase):
    """Strategies.prepare/commit → workflow → calculations 全链路（固定时钟、合成行情）。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.time = datetime(2025, 10, 1, tzinfo=timezone.utc).timestamp()
        self.repo = Repository(Path(self.tmp.name) / 'flow.sqlite', clock=lambda: self.time)
        self.core = Mandates(self.repo, 'plugin-flow-tests')
        self.volume_verified = True

        def history(instrument, start, end):
            rows = [x for x in bars(count=400) if start <= x['date'] <= end]
            if isinstance(instrument, dict):
                return response(instrument, rows, volume_verified=self.volume_verified)
            return {'records': rows, 'source': 'synthetic:plugin-integration', 'adjustment': 'qfq'}

        self.service = Strategies(self.core.store, history=history, clock=lambda: self.time)
        self.plugins_dir = Path(self.core.store.path).parent / 'strategy-plugins'
        self.seq = 0
        seed_securities()

    def tearDown(self):
        self.core.store.close()
        self.tmp.cleanup()

    def prepare(self, action, payload, owner='alice'):
        self.seq += 1
        return self.service.prepare(owner, 'chat',
                                    {'request_key': f'rk{self.seq}', 'action': action, 'payload': payload})

    def commit(self, preview):
        return self.service.commit('alice', 'chat',
                                   {'preview_id': preview['preview_id'], 'request_key': preview['request_key']})

    def command(self, action, payload):
        return self.commit(self.prepare(action, payload))

    def install(self, manifest):
        return self.service.plugins.commit_install_zip('alice', build_zip(manifest))

    def create_payload(self, **overrides):
        base = {'name': '插件趋势', 'plugin': {'package_id': PACKAGE_ID},
                'params': {'fast': 5, 'slow': 20},
                'securities': [dict(STOCK)], 'rationale': '用于受控测试的合成假设，不代表投资建议',
                'direction': '利好', 'auto_apply_evolution': False}
        base.update(overrides)
        return base

    # ── 场景 1：安装 → 创建 → 回测 → 影子 全链路 ─────────────────────

    def test_install_create_backtest_shadow_full_chain(self):
        manifest = plugin_manifest()
        installed = self.install(manifest)
        self.assertEqual(installed['status'], 'installed')
        checksum = installed['checksum_sha256']
        preview = self.prepare('create', self.create_payload())
        # 预览摘要使用插件展示名与中文参数名。
        self.assertIn('双均线ATR止损', preview['summary'])
        self.assertIn('快均线天数 5', preview['summary'])
        self.assertIn('慢均线天数 20', preview['summary'])
        self.assertIn(TIER1_RULE_SEMANTICS_VERSION, preview['summary'])
        result = self.commit(preview)
        self.assertEqual(result['run']['status'], 'completed')
        s = result['strategy']
        self.assertTrue(s['id'].startswith('STR_'))
        self.assertEqual(s['definition_version'], 2)
        self.assertEqual(s['rule_semantics_version'], TIER1_RULE_SEMANTICS_VERSION)
        self.assertEqual(s['kind'], 'plugin:' + PACKAGE_ID)
        self.assertEqual(s['plugin_ref'], {'package_id': PACKAGE_ID, 'version': '1.0.0',
                                           'tier': 'tier1_declarative', 'checksum_sha256': checksum})
        self.assertEqual(s['plugin_display_name'], '双均线ATR止损')
        self.assertEqual(s['rule_semantics'], manifest['summary'])
        self.assertFalse(s['requires_volume_verified'])
        self.assertEqual(s['params'], {'fast': 5, 'slow': 20, 'atr_n': 14, 'atr_k': 2.0})
        self.assertEqual(s['symbols'], ['600519'])
        self.assertEqual(s['instruments'], ['SSE:600519'])
        self.assertNotIn('plugin', s)
        self.assertEqual(s['status'], 'candidate')

        backtest = self.command('backtest', {'strategy_id': s['id'], 'revision': s['revision'], **BACKTEST_WINDOW})
        self.assertEqual(backtest['run']['status'], 'completed')
        report = backtest['strategy']['backtest']
        self.assertEqual(report['plugin_ref'], s['plugin_ref'])
        self.assertEqual(report['rule_semantics_version'], TIER1_RULE_SEMANTICS_VERSION)
        self.assertIn('net', report)
        self.assertIn('gross', report)
        self.assertIn('600519', report['extended_backtest']['per_symbol'])
        self.assertTrue(report['extended_backtest']['equity_curve']['out']['date'])
        self.assertEqual(backtest['strategy']['status'], 'active')

        shadow = self.command('shadow', {'strategy_id': s['id'], 'revision': backtest['strategy']['revision']})
        self.assertEqual(shadow['run']['status'], 'completed')
        snapshot = shadow['snapshot']
        self.assertTrue(snapshot['trajectory_id'].startswith('STJ_'))
        self.assertEqual(snapshot['rule_semantics_version'], TIER1_RULE_SEMANTICS_VERSION)
        # 后续影子沿用同一轨迹签名与 track_from，不拼接也不重置。
        self.time += 86400
        second = self.command('shadow', {'strategy_id': s['id'], 'revision': backtest['strategy']['revision']})
        self.assertEqual(second['run']['status'], 'completed')
        self.assertEqual(second['snapshot']['trajectory_id'], snapshot['trajectory_id'])
        self.assertEqual(second['snapshot']['track_from'], snapshot['track_from'])

    def evolution_parent(self):
        from huohuo.strategies.legacy.evolution_shared import settings
        from huohuo.strategies.legacy.runtime import runtime
        self.enterContext(runtime(self.service.clock))
        self.install(plugin_manifest())
        parent = self.command('create', self.create_payload())['strategy']
        parent = self.command('backtest', {'strategy_id': parent['id'],
            'revision': parent['revision'], **BACKTEST_WINDOW})['strategy']
        self.command('shadow', {'strategy_id': parent['id'], 'revision': parent['revision']})
        docs = Documents(self.core.store, 'alice')
        parent = docs.get('strategies', parent['id'])
        parent.update(status='active', verification_status='passed')
        parent['backtest']['thresholds_pass'] = True
        parent['backtest'].pop('extended_backtest', None)
        docs.set('strategies', parent['id'], parent)
        meta = docs.get('shadows', 'meta:' + parent['id'])
        for day in docs.all('shadow_equity'):
            docs.delete('shadow_equity', day)
        for i in range(settings.evolve_min_days):
            docs.set('shadow_equity', (date(2025, 8, 1) + timedelta(days=i)).isoformat(),
                {'overall_nav': 1.3, 'strategies': {parent['id']: {
                    'nav': 1.3, 'trajectory_id': meta['trajectory_id'],
                    'engine_version': parent['engine_version']}}})
        return docs, parent

    def test_plugin_evolution_preview_apply_backtest_shadow(self):
        from huohuo.strategies.legacy import evolution
        from huohuo.strategies.plugins.manifest import validate_params
        docs, parent = self.evolution_parent()
        registry = self.service.plugins
        preview = evolution.evolve(docs, strategy_id=parent['id'], plugin_registry=registry)
        self.assertIn('promote', [a['type'] for a in preview['actions']])
        mutations = [a for a in preview['actions'] if a['type'] == 'mutate']
        self.assertTrue(mutations)
        for action in mutations:
            self.assertNotEqual(action['params'], parent['params'])
            self.assertEqual(validate_params(plugin_manifest()['params_schema'], action['params']), action['params'])
            self.assertIs(type(action['params']['fast']), int)
            self.assertIs(type(action['params']['atr_k']), float)
            self.assertEqual(action['plugin_ref'], parent['plugin_ref'])
        status = evolution.status(docs, parent['id'], plugin_registry=registry)
        self.assertEqual(status['per_strategy'][0]['behavior'], '升级+变异')
        evolution.evolve(docs, apply=True, preview_token=preview['preview_token'],
                         strategy_id=parent['id'], plugin_registry=registry)
        child = docs.get('strategies', mutations[0]['sid'])
        for key in ('plugin_ref', 'plugin_display_name', 'rule_semantics_version', 'requires_volume_verified'):
            self.assertEqual(child[key], parent[key])
        self.assertEqual(child['rule_semantics_version'], 'tier1-declarative-v1')
        self.assertEqual(child['lineage'][0]['parent_id'], parent['id'])
        backtest = self.command('backtest', {'strategy_id': child['id'],
            'revision': child['revision'], **BACKTEST_WINDOW})
        self.assertEqual(backtest['run']['status'], 'completed')
        shadow = self.command('shadow', {'strategy_id': child['id'],
            'revision': backtest['strategy']['revision']})
        self.assertEqual(shadow['run']['status'], 'completed')

    def test_plugin_evolution_disabled_uninstalled_and_checksum_fail_closed(self):
        from huohuo.strategies.legacy import evolution
        docs, parent = self.evolution_parent()
        registry = self.service.plugins
        for state in ('missing_registry', 'disabled', 'uninstalled', 'checksum'):
            with self.subTest(state=state):
                preview = evolution.evolve(docs, strategy_id=parent['id'], plugin_registry=registry)
                self.assertTrue(any(a['type'] == 'mutate' for a in preview['actions']))
                original_get = registry.get_manifest
                def unavailable(*args, **kwargs):
                    if state == 'uninstalled':
                        return None
                    return dict(original_get(*args, **kwargs), checksum_sha256='f' * 64)
                if state == 'disabled':
                    registry.set_status('alice', PACKAGE_ID, '1.0.0', 'disabled')
                context = patch.object(registry, 'get_manifest', side_effect=unavailable) if state in ('uninstalled', 'checksum') else patch.object(registry, 'get_manifest', wraps=original_get)
                with context:
                    active_registry = None if state == 'missing_registry' else registry
                    with self.assertRaises(evolution.EvolutionPreviewConflict):
                        evolution.evolve(docs, apply=True, preview_token=preview['preview_token'],
                            strategy_id=parent['id'], plugin_registry=active_registry)
                    # Direct Documents callers have no outer workflow transaction; restore parent.
                    docs.set('strategies', parent['id'], parent)
                    blocked = evolution.evolve(docs, strategy_id=parent['id'], plugin_registry=active_registry)
                    self.assertEqual([a['type'] for a in blocked['actions']], ['promote'])
                if state == 'disabled':
                    registry.set_status('alice', PACKAGE_ID, '1.0.0', 'installed')

    def test_plugin_mutation_boundaries_cross_constraints_and_noop(self):
        from huohuo.strategies.legacy.evolution_02 import _mutate_plugin_params
        from huohuo.strategies.plugins.manifest import validate_params
        schema = {'properties': {
            'fast': {'type': 'integer', 'default': 4, 'minimum': 4, 'maximum': 5},
            'slow': {'type': 'integer', 'default': 5, 'minimum': 5, 'maximum': 5},
            'label': {'type': 'string', 'default': 'keep'},
            'ratio': {'type': 'number', 'default': 1.0, 'minimum': 0.5, 'maximum': 2.0}},
            'cross_constraints': [{'op': 'lt', 'left': 'fast', 'right': 'slow', 'message': 'fast < slow'}]}
        for branch in range(6):
            candidate = _mutate_plugin_params(schema, None, branch)
            self.assertIsNotNone(candidate)
            self.assertEqual(candidate['fast'], 4)
            self.assertEqual(candidate['label'], 'keep')
            self.assertEqual(validate_params(schema, candidate), candidate)
            self.assertEqual(candidate, _mutate_plugin_params(schema, None, branch))
        schema['properties']['ratio'].update(minimum=1.0, maximum=1.0)
        self.assertIsNone(_mutate_plugin_params(schema, None, 0))

    def test_definition_gene_and_content_addressing(self):
        manifest = plugin_manifest()
        self.install(manifest)
        frozen = manifest | {'checksum_sha256': compute_manifest_checksum(manifest)}
        d = definition(self.create_payload(params={'fast': 3, 'slow': 10}), plugin_manifest=frozen)
        self.assertEqual(d['gene'], {'kind': 'plugin:' + PACKAGE_ID,
                                     'params': {'fast': 3, 'slow': 10, 'atr_n': 14, 'atr_k': 2.0},
                                     'symbols': ['600519'], 'direction': '利好',
                                     'plugin_ref': d['plugin_ref']})
        self.assertEqual(d['execution_policy']['paper_trade'], True)
        # 契约 #4：内容哈希纳入 package_id / version / tier / checksum_sha256。
        same_content_other_package = plugin_manifest(package_id='community.demo.ma_atr_alt')
        other = same_content_other_package | {'checksum_sha256': compute_manifest_checksum(same_content_other_package)}
        d_alt = definition(self.create_payload(params={'fast': 3, 'slow': 10},
                                               plugin={'package_id': 'community.demo.ma_atr_alt'}),
                           plugin_manifest=other)
        self.assertNotEqual(d['id'], d_alt['id'])
        changed_content = plugin_manifest(summary='同版本但内容不同')
        changed = changed_content | {'checksum_sha256': compute_manifest_checksum(changed_content)}
        d_changed = definition(self.create_payload(params={'fast': 3, 'slow': 10}), plugin_manifest=changed)
        self.assertNotEqual(d['id'], d_changed['id'])

    def test_params_normalized_and_invalid_values_rejected(self):
        self.install(plugin_manifest())
        ok = self.command('create', self.create_payload(params={'fast': 3, 'slow': 10}))['strategy']
        self.assertEqual(ok['params'], {'fast': 3, 'slow': 10, 'atr_n': 14, 'atr_k': 2.0})
        for bad in [{'fast': 999, 'slow': 20}, {'fast': 20, 'slow': 5},
                    {'fast': 5, 'slow': 20, 'shell': 'x'}, {'atr_k': True}, {'atr_n': 1}]:
            with self.subTest(params=bad), self.assertRaises(Invalid):
                self.prepare('create', self.create_payload(name='坏参数', params=bad))
        with self.assertRaises(Invalid):
            self.prepare('create', self.create_payload(name='带kind', kind='momentum'))
        with self.assertRaises(Invalid):
            self.prepare('create', self.create_payload(name='超篮子',
                         securities=[dict(STOCK), {'code': '000001', 'name': '平安银行'},
                                     {'code': '600000', 'name': '浦发银行'}, {'code': '000002', 'name': '万科'}]))

    def test_a_share_only_plugin_rejects_fund_securities(self):
        etf = normalize([{'code': '510300', 'name': '合成沪深300ETF', 'kind': 'fund', 'exchange': 'SSE',
                          'fund_structure': 'etf', 'fund_type': '指数型',
                          'attributes': {'underlying_asset_class': 'equity'}}])[0] | {
                              'source_evidence': [{'provider': 'synthetic'}]}
        ref = {k: etf[k] for k in ('entity_id', 'instrument_key', 'identity_version')}
        payload = {'name': 'ETF插件', 'plugin': {'package_id': PACKAGE_ID}, 'params': {},
                   'securities': [{'code': '510300', 'name': '合成沪深300ETF', 'security': ref}],
                   'rationale': '合成测试', 'direction': '利好'}
        with patch('huohuo.research_entities.security_search.cached_name', return_value=etf):
            with self.assertRaises(Invalid):
                definition(payload, plugin_manifest=plugin_manifest())
            both = plugin_manifest(supported_asset_classes=['cn_a_share', 'cn_equity_etf'])
            ok = definition(payload, plugin_manifest=both | {'checksum_sha256': compute_manifest_checksum(both)})
            self.assertEqual(ok['securities'][0]['instrument_key'], 'SSE:510300')

    def test_asset_pool_rejected_for_declarative_plugin(self):
        pool = {'top_n': 1, 'rebalance_days': 5, 'ranking_days': 20, 'weighting': 'equal'}
        with self.assertRaises(Invalid):
            definition(self.create_payload(asset_pool=pool), plugin_manifest=plugin_manifest())

    # ── 场景 2：版本升级冻结 ─────────────────────────────────────────

    def test_version_upgrade_freezes_binding_and_changes_id(self):
        self.install(plugin_manifest(version='1.0.0'))
        self.install(plugin_manifest(version='1.1.0', display_name='双均线ATR止损 v1.1',
                                     summary='升级参数与摘要；受控合成回归用。'))
        s1 = self.command('create', self.create_payload(
            name='旧版', plugin={'package_id': PACKAGE_ID, 'version': '1.0.0'}))['strategy']
        s2 = self.command('create', self.create_payload(
            name='新版', plugin={'package_id': PACKAGE_ID, 'version': '1.1.0'}))['strategy']
        self.assertNotEqual(s1['id'], s2['id'])
        self.assertEqual(s1['plugin_ref']['version'], '1.0.0')
        self.assertEqual(s2['plugin_ref']['version'], '1.1.0')
        self.assertEqual(s2['plugin_display_name'], '双均线ATR止损 v1.1')
        # 不指定版本 → 解析到最新已安装版本。
        s3 = self.command('create', self.create_payload(
            name='默认版本', params={'fast': 3, 'slow': 10},
            plugin={'package_id': PACKAGE_ID}))['strategy']
        self.assertEqual(s3['plugin_ref']['version'], '1.1.0')
        # 旧策略冻结绑定 1.0.0，升级后仍可正常回测。
        rerun = self.command('backtest', {'strategy_id': s1['id'], 'revision': s1['revision'], **BACKTEST_WINDOW})
        self.assertEqual(rerun['run']['status'], 'completed')
        self.assertEqual(rerun['strategy']['backtest']['plugin_ref']['version'], '1.0.0')
        self.assertEqual(rerun['strategy']['backtest']['rule_semantics_version'], TIER1_RULE_SEMANTICS_VERSION)

    # ── 场景 3：卸载引用保护 ─────────────────────────────────────────

    def test_uninstall_reference_protection_keeps_old_strategies_running(self):
        self.install(plugin_manifest())
        s = self.command('create', self.create_payload())['strategy']
        manifest_file = self.plugins_dir / PACKAGE_ID / '1.0.0' / MANIFEST_NAME
        self.assertTrue(manifest_file.exists())
        result = self.service.plugins.uninstall('alice', PACKAGE_ID, '1.0.0')
        self.assertEqual(result['status'], 'uninstalled')
        self.assertTrue(result['preserved_for_references'])
        self.assertFalse(result['files_removed'])
        self.assertTrue(manifest_file.exists())
        # 旧策略仍可回测与影子：冻结 manifest 留在库内，指纹核验通过。
        rerun = self.command('backtest', {'strategy_id': s['id'], 'revision': s['revision'], **BACKTEST_WINDOW})
        self.assertEqual(rerun['run']['status'], 'completed')
        shadow = self.command('shadow', {'strategy_id': s['id'], 'revision': rerun['strategy']['revision']})
        self.assertEqual(shadow['run']['status'], 'completed')
        # 新创建引用已卸载插件（含不指定版本）一律拒绝。
        with self.assertRaises(Invalid):
            self.prepare('create', self.create_payload(name='卸载后',
                         plugin={'package_id': PACKAGE_ID, 'version': '1.0.0'}))
        with self.assertRaises(Invalid):
            self.prepare('create', self.create_payload(name='卸载后默认版本'))
        # 无引用的另一版本卸载 → 物理清理。
        self.install(plugin_manifest(version='2.0.0'))
        cleaned = self.service.plugins.uninstall('alice', PACKAGE_ID, '2.0.0')
        self.assertTrue(cleaned['files_removed'])
        self.assertFalse(cleaned['preserved_for_references'])
        self.assertFalse((self.plugins_dir / PACKAGE_ID / '2.0.0').exists())

    # ── 场景 4：停用拦截与成交量核验门禁 ─────────────────────────────

    def test_disabled_plugin_blocks_new_strategies_but_keeps_existing_running(self):
        self.install(plugin_manifest())
        s = self.command('create', self.create_payload())['strategy']
        self.service.plugins.set_status('alice', PACKAGE_ID, '1.0.0', 'disabled')
        with self.assertRaises(Invalid):
            self.prepare('create', self.create_payload(name='停用后', params={'fast': 3, 'slow': 10}))
        rerun = self.command('backtest', {'strategy_id': s['id'], 'revision': s['revision'], **BACKTEST_WINDOW})
        self.assertEqual(rerun['run']['status'], 'completed')

    def test_volume_verified_plugin_blocked_until_volume_verified(self):
        self.install(volume_gate_manifest())
        s = self.command('create', {'name': '放量', 'plugin': {'package_id': 'community.demo.volume_gate'},
                                    'params': {'n': 20}, 'securities': [dict(STOCK)],
                                    'rationale': '合成门禁测试', 'direction': '利好',
                                    'auto_apply_evolution': False})['strategy']
        self.assertTrue(s['requires_volume_verified'])
        self.volume_verified = False
        failed = self.command('backtest', {'strategy_id': s['id'], 'revision': s['revision'], **BACKTEST_WINDOW})
        self.assertEqual(failed['run']['status'], 'failed')
        self.assertIn('成交量', failed['run']['error'])
        self.assertEqual(failed['strategy']['status'], 'candidate')
        self.volume_verified = True
        ok = self.command('backtest', {'strategy_id': s['id'], 'revision': s['revision'], **BACKTEST_WINDOW})
        self.assertEqual(ok['run']['status'], 'completed')
        self.assertEqual(ok['strategy']['backtest']['plugin_ref']['package_id'], 'community.demo.volume_gate')

    # ── 场景 5：check_scope 与 Fail-Closed ───────────────────────────

    def test_check_scope_accepts_plugin_versions_and_rejects_tampering(self):
        self.install(plugin_manifest())
        s = self.command('create', self.create_payload())['strategy']
        docs = Documents(self.core.store, 'alice')
        check_scope(docs)
        docs.set('strategies', s['id'], {**s, 'rule_semantics_version': 'six-rules-v1'})
        with self.assertRaises(Conflict):
            check_scope(docs)
        docs.set('strategies', s['id'], {**s, 'engine_version': 'tampered'})
        with self.assertRaises(Conflict):
            check_scope(docs)
        docs.set('strategies', s['id'], s)
        check_scope(docs, s['id'])

    def test_plugin_signal_fail_closed_without_registry_or_on_mismatch(self):
        from huohuo.strategies.calculations import backtest as run_backtest, shadow_result
        from huohuo.strategies.legacy.runtime import runtime
        self.install(plugin_manifest())
        s = self.command('create', self.create_payload())['strategy']
        docs = Documents(self.core.store, 'alice')
        # 缺注册表 → Fail-Closed。
        with self.assertRaises(ToolUnavailable):
            run_backtest(s, dict(BACKTEST_WINDOW), self.service.history, self.service.clock)
        with runtime(self.service.clock), self.assertRaises(ToolUnavailable):
            shadow_result(s, docs, self.service.history, self.service.today(), self.service.clock)
        # 指纹不符 → Fail-Closed。
        tampered = {**s, 'plugin_ref': {**s['plugin_ref'], 'checksum_sha256': 'f' * 64}}
        with self.assertRaises(ToolUnavailable):
            run_backtest(tampered, dict(BACKTEST_WINDOW), self.service.history, self.service.clock,
                         plugin_registry=self.service.plugins, principal='alice')
        # 从未安装的包 → Fail-Closed。
        ghost = {**s, 'plugin_ref': {**s['plugin_ref'], 'package_id': 'community.demo.ghost',
                                     'checksum_sha256': 'f' * 64}}
        with self.assertRaises(ToolUnavailable):
            run_backtest(ghost, dict(BACKTEST_WINDOW), self.service.history, self.service.clock,
                         plugin_registry=self.service.plugins, principal='alice')

    # ── 场景 6：内置 legacy 包与动态资产池零回归 ─────────────────────

    def test_legacy_builtin_plugin_produces_identical_ids(self):
        params_by_kind = {
            'ma_cross': {'fast': 5, 'slow': 20},
            'momentum': {'n': 10},
            'breakout': {'n': 20},
            'rsi_reversal': {'n': 14, 'oversold': 30, 'overbought': 70},
            'bollinger': {'n': 20, 'k': 2.0},
            'volume_breakout': {'n': 20, 'vol_mult': 1.5},
        }
        for kind, params in params_by_kind.items():
            package_id = LEGACY_KIND_TO_PACKAGE_ID[kind]
            manifest = get_builtin_manifest(package_id)
            base = {'name': '对齐测试', 'params': params, 'securities': [dict(STOCK)],
                    'rationale': '合成对齐', 'direction': '利好'}
            legacy = definition({**base, 'kind': kind})
            via_plugin = definition({**base, 'plugin': {'package_id': package_id}}, plugin_manifest=manifest)
            self.assertEqual(legacy['id'], via_plugin['id'], kind)
            self.assertEqual(legacy['rule_semantics_version'], via_plugin['rule_semantics_version'])
            self.assertEqual(legacy['rule_semantics'], via_plugin['rule_semantics'])
            self.assertNotIn('plugin_ref', via_plugin)
            self.assertNotIn('plugin', via_plugin)
        # 显式 kind 与 legacy_kind 冲突时拒绝，不静默换规则。
        with self.assertRaises(Invalid):
            definition({'name': '冲突', 'kind': 'momentum', 'params': {'n': 10},
                        'plugin': {'package_id': LEGACY_KIND_TO_PACKAGE_ID['ma_cross']},
                        'securities': [dict(STOCK)], 'rationale': '合成', 'direction': '利好'},
                       plugin_manifest=get_builtin_manifest('builtin.huohuo.ma_cross'))

    def test_dynamic_asset_pool_definition_is_unchanged(self):
        pool = {'top_n': 1, 'rebalance_days': 5, 'ranking_days': 20, 'weighting': 'equal'}
        pool_definition = definition({
            'name': '动态池', 'kind': 'momentum', 'params': {'n': 10},
            'securities': [{'code': '600519', 'name': '贵州茅台'}, {'code': '000001', 'name': '平安银行'}],
            'rationale': '合成池测试', 'direction': '利好', 'asset_pool': pool})
        semantic = {'kind': 'momentum', 'params': {'n': 10}, 'symbols': ['000001', '600519'],
                    'direction': '利好', 'asset_pool': pool}
        self.assertEqual(pool_definition['id'], 'STR_' + digest(semantic)[:24])
        self.assertNotIn('plugin_ref', pool_definition)
        self.assertNotIn('definition_version', pool_definition)


class PluginHttpTests(unittest.TestCase):
    """真实 loopback HTTP：6 个 /strategies/plugins* 端点与 principal 隔离。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.server = Service({'host': '127.0.0.1', 'port': 0,
                               'database': str(Path(self.tmp.name) / 'api.sqlite'),
                               'principal': 'alice', 'instance_id': 'plugin-http-tests',
                               'user_token': 'test-user', 'worker_token': 'test-worker'})
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.client = build_opener(ProxyHandler({}))
        from source_fixtures import directory
        directory(self.server)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.server.mandates.store.close()
        self.tmp.cleanup()

    def call(self, path, body=None, token='test-user'):
        req = Request(f'http://127.0.0.1:{self.server.server_port}' + path,
                      data=None if body is None else json.dumps(body).encode(),
                      headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
        try:
            with self.client.open(req, timeout=15) as r:
                return r.status, json.load(r)
        except HTTPError as e:
            with e:
                return e.code, json.load(e)

    def b64(self, manifest=None):
        return base64.b64encode(build_zip(manifest or plugin_manifest())).decode('ascii')

    def test_list_requires_auth_and_returns_seven_builtins(self):
        self.assertEqual(self.call('/strategies/plugins', token='wrong')[0], 403)
        status, data = self.call('/strategies/plugins')
        self.assertEqual(status, 200)
        self.assertEqual(len(data['plugins']), 7)
        self.assertTrue(all(item['trust_level'] == 'builtin' for item in data['plugins']))

    def test_preview_install_then_install_and_list(self):
        status, preview = self.call('/strategies/plugins/preview-install', {'zip_base64': self.b64()})
        self.assertEqual(status, 200)
        self.assertEqual(preview['package_id'], PACKAGE_ID)
        self.assertEqual(preview['display_name'], '双均线ATR止损')
        self.assertEqual(preview['tier'], 'tier1_declarative')
        self.assertRegex(preview['checksum_sha256'], r'^[0-9a-f]{64}$')
        self.assertEqual(len(preview['params_summary']), 4)
        self.assertIn('策略包', preview['summary_text'])
        status, installed = self.call('/strategies/plugins/install',
                                      {'zip_base64': self.b64(), 'trust_level': 'community_verified'})
        self.assertEqual(status, 200)
        self.assertEqual(installed['status'], 'installed')
        self.assertEqual(installed['trust_level'], 'community_verified')
        _, listed = self.call('/strategies/plugins')
        self.assertEqual(len(listed['plugins']), 8)
        mine = [p for p in listed['plugins'] if p['package_id'] == PACKAGE_ID]
        self.assertEqual(mine[0]['status'], 'installed')
        self.assertNotIn('manifest_json', mine[0])

    def test_invalid_base64_oversize_and_field_injection_rejected(self):
        for body in [{'zip_base64': '!!!!not-base64!!!!'}, {'zip_base64': 123},
                     {'zip_base64': 'A' * 3_000_001}, {'zip_base64': self.b64(), 'principal': 'bob'},
                     {'zip_base64': self.b64(), 'path': '/tmp/evil'}]:
            with self.subTest(keys=sorted(body)):
                status, data = self.call('/strategies/plugins/install', body)
                self.assertEqual(status, 400)
                self.assertEqual(data['error'], 'invalid_request')
        self.assertEqual(self.call('/strategies/plugins/status', {'package_id': PACKAGE_ID})[0], 400)

    def test_tier2_rejected_with_forward_contract_code(self):
        manifest = plugin_manifest(package_id='community.future.sandbox', tier='tier2_python_sandbox',
                                   entrypoint='strategy.main', runtime_spec={'runtime': 'python'})
        del manifest['ir_spec']
        status, data = self.call('/strategies/plugins/install', {'zip_base64': self.b64(manifest)})
        self.assertEqual(status, 400)
        self.assertEqual(data['code'], 'UNSUPPORTED_TIER_IN_CURRENT_VERSION')

    def test_conflicts_return_409(self):
        self.call('/strategies/plugins/install', {'zip_base64': self.b64()})
        status, data = self.call('/strategies/plugins/install', {'zip_base64': self.b64()})
        self.assertEqual(status, 409)
        self.assertEqual(data['code'], 'PLUGIN_CONFLICT')
        builtin_zip = build_zip(plugin_manifest(package_id='builtin.huohuo.momentum'))
        status, data = self.call('/strategies/plugins/preview-install',
                                 {'zip_base64': base64.b64encode(builtin_zip).decode('ascii')})
        self.assertEqual(status, 409)
        self.assertEqual(data['code'], 'PLUGIN_CONFLICT')

    def test_status_uninstall_export_and_reimport(self):
        self.call('/strategies/plugins/install', {'zip_base64': self.b64()})
        status, disabled = self.call('/strategies/plugins/status',
                                     {'package_id': PACKAGE_ID, 'version': '1.0.0', 'status': 'disabled'})
        self.assertEqual(status, 200)
        self.assertEqual(disabled['status'], 'disabled')
        status, enabled = self.call('/strategies/plugins/status',
                                    {'package_id': PACKAGE_ID, 'version': '1.0.0', 'status': 'installed'})
        self.assertEqual(status, 200)
        self.assertEqual(enabled['status'], 'installed')
        status, exported = self.call('/strategies/plugins/export', {'package_id': PACKAGE_ID})
        self.assertEqual(status, 200)
        self.assertEqual(exported['package_id'], PACKAGE_ID)
        self.assertEqual(exported['version'], '1.0.0')
        _, listed = self.call('/strategies/plugins')
        installed_checksum = next(p['checksum_sha256'] for p in listed['plugins']
                                  if p['package_id'] == PACKAGE_ID and p['version'] == '1.0.0')
        parsed = parse_hhstrat_zip(base64.b64decode(exported['zip_base64']))
        self.assertEqual(parsed.checksum_sha256, installed_checksum)
        status, uninstalled = self.call('/strategies/plugins/uninstall',
                                        {'package_id': PACKAGE_ID, 'version': '1.0.0'})
        self.assertEqual(status, 200)
        self.assertEqual(uninstalled['status'], 'uninstalled')
        self.assertTrue(uninstalled['files_removed'])
        # 导出包原样重装（同内容同版本）。
        status, reinstalled = self.call('/strategies/plugins/install', {'zip_base64': exported['zip_base64']})
        self.assertEqual(status, 200)
        self.assertEqual(reinstalled['status'], 'installed')
        # 内置包可导出、不可启停/卸载。
        status, builtin_export = self.call('/strategies/plugins/export', {'package_id': 'builtin.huohuo.ma_cross'})
        self.assertEqual(status, 200)
        self.assertEqual(parse_hhstrat_zip(base64.b64decode(builtin_export['zip_base64'])).manifest['legacy_kind'],
                         'ma_cross')
        self.assertEqual(self.call('/strategies/plugins/status',
                                   {'package_id': 'builtin.huohuo.ma_cross', 'version': '1.0.0',
                                    'status': 'disabled'})[0], 409)
        self.assertEqual(self.call('/strategies/plugins/uninstall',
                                   {'package_id': 'builtin.huohuo.ma_cross', 'version': '1.0.0'})[0], 409)
        status, data = self.call('/strategies/plugins/export', {'package_id': 'community.demo.missing'})
        self.assertEqual(status, 400)
        self.assertEqual(data['code'], 'STRATEGY_PLUGIN_ERROR')

    def test_install_create_and_backtest_through_http(self):
        self.call('/strategies/plugins/install', {'zip_base64': self.b64()})
        # Keep the real gateway, calendar, proof and workflow. Only supply synthetic inputs.
        from huohuo.data_plane import DataResponse
        from source_fixtures import calendar, grant
        registry = self.server.data_plane_registry
        class SyntheticBars:
            meta=registry.get_meta("baostock")
            def fetch(self, req, config):
                rows=[x for x in bars() if req.start_date <= x["date"] <= req.end_date]
                return DataResponse("baostock","L1",req.capability,rows,symbol=req.symbol,asset_class=req.asset_class,
                                    adjustment=req.adjustment,volume_verified=True,volume_unit="shares",
                                    volume_unit_evidence="fixture contract")
        calendar(registry,[x["date"] for x in bars()])
        grant(registry,"baostock")
        registry.register(SyntheticBars())
        _, preview = self.call('/strategies/prepare', {'session_id': 'chat', 'request_key': 'http-plugin-1',
            'action': 'create', 'payload': http_create_payload()})
        self.assertEqual(preview['status'], 'pending')
        self.assertIn('双均线ATR止损', preview['summary'])
        code, committed = self.call('/strategies/commit',
                                    {'session_id': 'chat', 'preview_id': preview['preview_id'],
                                     'request_key': 'http-plugin-1'})
        self.assertEqual(code, 200)
        self.assertEqual(committed['run']['status'], 'completed')
        strategy = committed['strategy']
        self.assertEqual(strategy['plugin_ref']['package_id'], PACKAGE_ID)
        sid, revision = strategy['id'], strategy['revision']
        code, run = self.call('/strategies/prepare', {'session_id': 'chat', 'request_key': 'http-plugin-2',
            'action': 'backtest',
            'payload': {'strategy_id': sid, 'revision': revision, **BACKTEST_WINDOW}})
        self.assertEqual(code, 200)
        code, done = self.call('/strategies/commit', {'session_id': 'chat',
            'preview_id': run['preview_id'], 'request_key': 'http-plugin-2'})
        self.assertEqual(code, 200)
        self.assertEqual(done['run']['status'], 'completed')
        report = done['strategy']['backtest']
        self.assertEqual(report['plugin_ref'], strategy['plugin_ref'])
        self.assertEqual(report['rule_semantics_version'], TIER1_RULE_SEMANTICS_VERSION)
        self.assertIn('600519', report['extended_backtest']['per_symbol'])


if __name__ == '__main__':
    unittest.main()