# -*- coding: utf-8 -*-
"""V1.5 Phase 1 Track A 策略插件包零网络回归：迁移、Manifest、DSL 审计/执行、
内置包数值一致、.hhstrat.zip 安装管线与注册表。全部使用合成数据与本地 SQLite。
"""

import io
import json
import math
import tempfile
import unittest
import zipfile
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore
from huohuo.strategies.plugins import (
    BUILTIN_MANIFESTS,
    LEGACY_KIND_TO_PACKAGE_ID,
    PACKAGE_ID_TO_LEGACY_KIND,
    BuiltinLegacyRunner,
    DeclarativeIRRunner,
    DslAuditError,
    ManifestInvalidError,
    PackageIntegrityError,
    ParamsInvalidError,
    PluginConflictError,
    PluginRef,
    RunnerRegistry,
    StrategyPluginError,
    StrategyPluginRegistry,
    StrategySliceContext,
    Tier1DslAuditor,
    TierAuditPipeline,
    build_install_preview,
    compute_manifest_checksum,
    get_builtin_manifest,
    parse_hhstrat_zip,
    validate_manifest,
    validate_params,
)

TIMING = 'evaluate_at_close_execute_next_open'
MANIFEST_NAME = 'huohuo-strategy.manifest.json'


def bars(count=120, start='2025-01-01'):
    """确定性合成行情（与 test_strategy_domain 同型），不是市场数据。"""

    first = date.fromisoformat(start)
    result = []
    for i in range(count):
        price = 20 + i * 0.015 + 4 * math.sin(i / 7)
        result.append({
            'date': (first + timedelta(days=i)).isoformat(),
            'open': price,
            'high': price + 1,
            'low': price - 1,
            'close': price + 0.2,
            'volume': 100000 + i,
        })
    return result


def frame(closes, volumes=None, *, high_offset=1.0, low_offset=1.0):
    first = date(2025, 1, 1)
    rows = []
    for i, close in enumerate(closes):
        rows.append({
            'date': (first + timedelta(days=i)).isoformat(),
            'open': close,
            'high': close + high_offset,
            'low': close - low_offset,
            'close': close,
            'volume': volumes[i] if volumes is not None else 1000,
        })
    return pd.DataFrame(rows)


def community_manifest(package_id='community.test.strategy', version='1.0.0', **overrides):
    manifest = {
        'manifest_version': '1.0',
        'package_id': package_id,
        'version': version,
        'display_name': '双均线趋势测试',
        'summary': '快均线高于慢均线持多，死叉平仓；受控合成回归用。',
        'author': {'name': 'community-test'},
        'license': 'Apache-2.0',
        'tier': 'tier1_declarative',
        'risk_tags': ['trend_following', 'long_only'],
        'supported_asset_classes': ['cn_a_share', 'cn_equity_etf'],
        'universe_mode': 'basket_or_pool',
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
            },
            'cross_constraints': [{'op': 'lt', 'left': 'fast', 'right': 'slow', 'message': '快均线天数必须小于慢均线天数'}],
        },
        'ir_spec': {
            'indicators': {'ma_fast': 'SMA(close, $fast)', 'ma_slow': 'SMA(close, $slow)'},
            'entry': 'ma_fast > ma_slow',
            'exit': 'ma_fast < ma_slow',
            'timing': TIMING,
        },
        'disclaimer': '研究与历史模拟模板，不构成投资建议或收益承诺。',
    }
    manifest.update(overrides)
    return manifest


def ir_manifest(indicators, entry, exit=None, params_schema=None, package_id='community.test.dsl'):
    manifest = community_manifest(
        package_id=package_id,
        params_schema=params_schema if params_schema is not None else {
            'type': 'object', 'additionalProperties': False, 'properties': {},
        },
    )
    ir_spec = {'indicators': indicators, 'entry': entry, 'timing': TIMING}
    if exit is not None:
        ir_spec['exit'] = exit
    manifest['ir_spec'] = ir_spec
    return manifest


def build_zip(manifest, manifest_path=MANIFEST_NAME, extra=(), raw_manifest=None):
    buffer = io.BytesIO()
    payload = raw_manifest if raw_manifest is not None else json.dumps(manifest, ensure_ascii=False)
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(manifest_path, payload)
        for name, data in extra:
            zf.writestr(name, data)
    return buffer.getvalue()


def make_store(root):
    return SqliteBusinessStore(Path(root) / 'business.sqlite3')


def audit_rows(store, principal):
    return [dict(row) for row in store._connect().execute(
        'SELECT * FROM strategy_plugin_audit WHERE principal = ? ORDER BY id', (principal,)).fetchall()]


class MigrationSqlTests(unittest.TestCase):
    """029 迁移：纯分号拆分、落库与幂等重跑。"""

    def sql_text(self):
        path = Path(__file__).resolve().parents[1] / 'sidecar/huohuo/research_partner/migrations/029_strategy_plugins.sql'
        return path.read_text(encoding='utf-8')

    def test_sql_is_semicolon_splitable_and_trigger_free(self):
        sql = self.sql_text()
        body = '\n'.join(line for line in sql.splitlines() if not line.strip().startswith('--'))
        statements = [item.strip() for item in body.split(';') if item.strip()]
        self.assertEqual(len(statements), 4, '应为 2 张建表 + 2 条索引，且语句内不得含分号')
        self.assertTrue(all(item.upper().startswith('CREATE') for item in statements))
        self.assertNotIn('TRIGGER', sql.upper())
        joined = ' '.join(statements)
        self.assertIn('strategy_plugins', joined)
        self.assertIn('strategy_plugin_audit', joined)

    def test_store_applies_migration_and_rerun_is_idempotent(self):
        with tempfile.TemporaryDirectory() as raw:
            store = make_store(raw)
            connection = store._connect()
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            self.assertIn('strategy_plugins', tables)
            self.assertIn('strategy_plugin_audit', tables)
            indexes = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='index'")}
            self.assertIn('strategy_plugins_owner', indexes)
            self.assertIn('strategy_plugin_audit_owner', indexes)
            versions = connection.execute(
                "SELECT count(*) FROM schema_migrations WHERE version='029_strategy_plugins'").fetchone()[0]
            self.assertEqual(versions, 1)
            store.close()
            reopened = make_store(raw)
            self.assertEqual(reopened._connect().execute(
                "SELECT count(*) FROM schema_migrations WHERE version='029_strategy_plugins'").fetchone()[0], 1)
            reopened._connect().execute(
                "INSERT INTO strategy_plugins(principal, package_id, version, tier, trust_level, checksum_sha256, "
                "manifest_json, status, installed_at, installed_by_principal, updated_at) "
                "VALUES('alice','community.x','1.0.0','tier1_declarative','local_manual','abc','{}','installed','t','alice','t')")
            reopened.close()
            third = make_store(raw)
            self.assertEqual(third._connect().execute(
                'SELECT count(*) FROM strategy_plugins').fetchone()[0], 1)
            third.close()


class ManifestValidationTests(unittest.TestCase):
    def test_valid_tier1_manifest_passes(self):
        manifest = validate_manifest(community_manifest())
        self.assertEqual(manifest['manifest_version'], '1.0')

    def test_builtin_legacy_manifest_with_null_ir_spec_passes(self):
        manifest = validate_manifest(get_builtin_manifest('builtin.huohuo.ma_cross'))
        self.assertIsNone(manifest['ir_spec'])
        self.assertEqual(manifest['legacy_kind'], 'ma_cross')

    def test_tier2_polymorphic_slots_pass_structure_validation(self):
        manifest = community_manifest(
            package_id='community.future.sandbox',
            tier='tier2_python_sandbox',
            entrypoint='strategy.main',
            runtime_spec={'runtime': 'python', 'version': '3.11'},
            signature=None,
        )
        del manifest['ir_spec']
        validated = validate_manifest(manifest)
        self.assertEqual(validated['tier'], 'tier2_python_sandbox')
        self.assertEqual(validated['entrypoint'], 'strategy.main')
        self.assertEqual(validated['runtime_spec'], {'runtime': 'python', 'version': '3.11'})

    def test_tier3_external_manifest_passes_structure_validation(self):
        manifest = community_manifest(package_id='community.future.bridge', tier='tier3_external', runtime_spec={'bridge': 'qlib'})
        del manifest['ir_spec']
        self.assertEqual(validate_manifest(manifest)['tier'], 'tier3_external')

    def test_invalid_manifests_are_rejected(self):
        cases = {
            'bad_manifest_version': {'manifest_version': '2.0'},
            'uppercase_package_id': {'package_id': 'Community.Test.Strategy'},
            'single_segment_package_id': {'package_id': 'community'},
            'seven_segment_package_id': {'package_id': 'a.b.c.d.e.f.g'},
            'long_package_id': {'package_id': 'community.' + '.'.join(['seg'] * 5) + 'x' * 60},
            'bad_version': {'version': '1.0'},
            'empty_display_name': {'display_name': ''},
            'long_summary': {'summary': 'x' * 401},
            'author_without_name': {'author': {'contact': 'x'}},
            'empty_license': {'license': ''},
            'unknown_tier': {'tier': 'tier9'},
            'empty_disclaimer': {'disclaimer': ''},
            'unknown_top_level_key': {'extra_field': 1},
            'missing_disclaimer': None,
            'bad_checksum': {'checksum_sha256': 'zz'},
            'bad_asset_class': {'supported_asset_classes': ['us_stock']},
            'bad_universe_mode': {'universe_mode': 'random'},
            'data_requirements_missing_key': {'data_requirements': {'frequency': '1d'}},
            'data_requirements_bool_string': {'data_requirements': {
                'frequency': '1d', 'fields': ['close'], 'requires_volume_verified': 'yes',
                'min_warmup_bars': 1, 'adjustment': 'qfq'}},
            'data_requirements_bool_warmup': {'data_requirements': {
                'frequency': '1d', 'fields': ['close'], 'requires_volume_verified': False,
                'min_warmup_bars': True, 'adjustment': 'qfq'}},
            'params_schema_array': {'params_schema': {'type': 'array', 'properties': {}}},
            'params_schema_allows_extra': {'params_schema': {
                'type': 'object', 'additionalProperties': True, 'properties': {}}},
            'property_bad_type': {'params_schema': {'type': 'object', 'properties': {
                'n': {'type': 'array', 'default': []}}}},
            'property_unknown_key': {'params_schema': {'type': 'object', 'properties': {
                'n': {'type': 'integer', 'description': 'x'}}}},
            'property_default_mismatch': {'params_schema': {'type': 'object', 'properties': {
                'n': {'type': 'integer', 'default': '5'}}}},
            'cross_constraint_bad_op': {'params_schema': {'type': 'object', 'properties': {
                'a': {'type': 'integer'}, 'b': {'type': 'integer'}},
                'cross_constraints': [{'op': 'lte', 'left': 'a', 'right': 'b', 'message': 'x'}]}},
            'cross_constraint_unknown_side': {'params_schema': {'type': 'object', 'properties': {
                'a': {'type': 'integer'}},
                'cross_constraints': [{'op': 'lt', 'left': 'a', 'right': 'b', 'message': 'x'}]}},
            'ir_spec_missing_timing': {'ir_spec': {'indicators': {}, 'entry': 'close > 0'}},
            'ir_spec_bad_timing': {'ir_spec': {'indicators': {}, 'entry': 'close > 0', 'timing': 'whenever'}},
            'ir_spec_too_many_indicators': {'ir_spec': {
                'indicators': {f'x{i}': 'close > 0' for i in range(33)},
                'entry': 'close > 0', 'timing': TIMING}},
            'ir_spec_empty_entry': {'ir_spec': {'indicators': {}, 'entry': '', 'timing': TIMING}},
            'ir_spec_empty_indicator': {'ir_spec': {'indicators': {'x': ''}, 'entry': 'close > 0', 'timing': TIMING}},
            'tier1_without_ir_spec': {'ir_spec': None},
            'legacy_kind_on_community': {'legacy_kind': 'momentum'},
            'ir_spec_on_tier2': None,
            'empty_entrypoint': {'entrypoint': ''},
            'risk_tags_not_list': {'risk_tags': 'trend'},
        }
        for label, overrides in cases.items():
            with self.subTest(case=label):
                if label == 'missing_disclaimer':
                    manifest = community_manifest()
                    del manifest['disclaimer']
                elif label == 'ir_spec_on_tier2':
                    manifest = community_manifest(tier='tier2_python_sandbox')
                    manifest['entrypoint'] = 'strategy.main'
                else:
                    manifest = community_manifest(**overrides)
                with self.assertRaises(ManifestInvalidError):
                    validate_manifest(manifest)

    def test_non_dict_manifest_rejected(self):
        with self.assertRaises(ManifestInvalidError):
            validate_manifest(['not', 'a', 'dict'])

    def test_checksum_is_deterministic_and_excludes_signature_fields(self):
        manifest = community_manifest()
        first = compute_manifest_checksum(manifest)
        self.assertEqual(first, compute_manifest_checksum(dict(manifest)))
        with_checksum = dict(manifest, checksum_sha256='a' * 64, signature='sig')
        self.assertEqual(compute_manifest_checksum(with_checksum), first)
        changed = dict(manifest, summary='改动了摘要')
        self.assertNotEqual(compute_manifest_checksum(changed), first)

    def test_builtin_checksums_match_recomputation(self):
        for package_id, manifest in BUILTIN_MANIFESTS.items():
            with self.subTest(package_id=package_id):
                self.assertRegex(manifest['checksum_sha256'], r'^[0-9a-f]{64}$')
                self.assertEqual(compute_manifest_checksum(manifest), manifest['checksum_sha256'])


class ParamsValidationTests(unittest.TestCase):
    def schema(self):
        return {
            'type': 'object',
            'additionalProperties': False,
            'properties': {
                'fast': {'type': 'integer', 'default': 5, 'minimum': 2, 'maximum': 30},
                'ratio': {'type': 'number', 'default': 1.5, 'minimum': 0.5, 'maximum': 4.0},
                'flag': {'type': 'boolean', 'default': True},
                'mode': {'type': 'string', 'default': 'qfq', 'enum': ['qfq', 'none']},
            },
        }

    def test_defaults_are_filled_and_unknown_fields_rejected(self):
        schema = self.schema()
        result = validate_params(schema, {})
        self.assertEqual(result, {'fast': 5, 'ratio': 1.5, 'flag': True, 'mode': 'qfq'})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'shell': 'bad'})
        self.assertEqual(validate_params(schema, None), result)

    def test_bool_is_never_treated_as_int_or_number(self):
        schema = {'type': 'object', 'properties': {
            'count': {'type': 'integer', 'default': 1},
            'ratio': {'type': 'number', 'default': 1.0},
        }}
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'count': True})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'ratio': False})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'count': 1.0})

    def test_number_bounds_finiteness_and_enum(self):
        schema = self.schema()
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'ratio': 0.4})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'ratio': 4.1})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'ratio': float('nan')})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'ratio': float('inf')})
        self.assertEqual(validate_params(schema, {'mode': 'none'})['mode'], 'none')
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'mode': 'hfq'})

    def test_integer_bounds_are_inclusive(self):
        schema = {'type': 'object', 'properties': {'n': {'type': 'integer', 'minimum': 2, 'maximum': 30}}}
        self.assertEqual(validate_params(schema, {'n': 2})['n'], 2)
        self.assertEqual(validate_params(schema, {'n': 30})['n'], 30)
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'n': 1})
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {'n': 31})

    def test_missing_without_default_is_rejected(self):
        schema = {'type': 'object', 'properties': {'strict': {'type': 'integer'}}}
        with self.assertRaises(ParamsInvalidError):
            validate_params(schema, {})

    def test_cross_constraints_are_enforced(self):
        manifest = community_manifest()
        with self.assertRaises(ParamsInvalidError) as caught:
            validate_params(manifest['params_schema'], {'fast': 20, 'slow': 5})
        self.assertEqual(caught.exception.message, '快均线天数必须小于慢均线天数')
        self.assertEqual(validate_params(manifest['params_schema'], {'fast': 2, 'slow': 5})['fast'], 2)
        with self.assertRaises(ParamsInvalidError):
            validate_params(manifest['params_schema'], {'fast': 5, 'slow': 5})

    def test_non_dict_params_rejected(self):
        with self.assertRaises(ParamsInvalidError):
            validate_params(self.schema(), ['fast'])

class BuiltinPackageTests(unittest.TestCase):
    def test_seven_builtin_packages_and_mappings(self):
        self.assertEqual(len(BUILTIN_MANIFESTS), 7)
        for package_id in BUILTIN_MANIFESTS:
            self.assertTrue(package_id.startswith('builtin.huohuo.'))
        self.assertEqual(len(LEGACY_KIND_TO_PACKAGE_ID), 6)
        self.assertEqual(len(PACKAGE_ID_TO_LEGACY_KIND), 7)
        self.assertEqual(PACKAGE_ID_TO_LEGACY_KIND['builtin.huohuo.asset_pool_momentum_v1'], 'momentum')
        self.assertEqual(PACKAGE_ID_TO_LEGACY_KIND['builtin.huohuo.rsi_reversal_v1'], 'rsi_reversal')
        for kind, package_id in LEGACY_KIND_TO_PACKAGE_ID.items():
            self.assertEqual(PACKAGE_ID_TO_LEGACY_KIND[package_id], kind)

    def test_builtin_metadata_aligns_with_legacy_contracts(self):
        from huohuo.strategies.validation import RULES, RULE_SEMANTICS
        from huohuo.strategies.confirmation import RULE_NAMES, PARAM_NAMES
        for kind, rules in RULES.items():
            manifest = get_builtin_manifest(LEGACY_KIND_TO_PACKAGE_ID[kind])
            properties = manifest['params_schema']['properties']
            self.assertEqual(set(properties), set(rules))
            for key, (default, low, high) in rules.items():
                self.assertEqual(properties[key]['default'], default)
                self.assertEqual(properties[key]['minimum'], low)
                self.assertEqual(properties[key]['maximum'], high)
                self.assertEqual(properties[key]['title'], PARAM_NAMES[key])
            self.assertEqual(manifest['summary'], RULE_SEMANTICS[kind])
            self.assertEqual(manifest['display_name'], RULE_NAMES[kind])
        pool = get_builtin_manifest('builtin.huohuo.asset_pool_momentum_v1')
        self.assertEqual(pool['universe_mode'], 'asset_pool')
        self.assertEqual(pool['supported_asset_classes'], ['cn_a_share'])
        self.assertEqual(set(pool['params_schema']['properties']), set(RULES['momentum']))

    def test_volume_breakout_requires_volume_and_ma_cross_constraint(self):
        volume_manifest = get_builtin_manifest('builtin.huohuo.volume_breakout')
        self.assertTrue(volume_manifest['data_requirements']['requires_volume_verified'])
        self.assertIn('volume', volume_manifest['data_requirements']['fields'])
        ma_manifest = get_builtin_manifest('builtin.huohuo.ma_cross')
        with self.assertRaises(ParamsInvalidError):
            validate_params(ma_manifest['params_schema'], {'fast': 20, 'slow': 5})

    def test_get_builtin_manifest_returns_deep_copy(self):
        manifest = get_builtin_manifest('builtin.huohuo.momentum')
        manifest['display_name'] = '被篡改'
        self.assertNotEqual(get_builtin_manifest('builtin.huohuo.momentum')['display_name'], '被篡改')

    def test_builtin_legacy_runner_matches_signal_series_exactly(self):
        from huohuo.strategies.legacy.strategies_01 import signal_series
        runner = BuiltinLegacyRunner()
        df = pd.DataFrame(bars(count=200))
        param_sets = {
            'ma_cross': [{'fast': 5, 'slow': 20}, {'fast': 2, 'slow': 5}, {'fast': 30, 'slow': 120}],
            'momentum': [{'n': 10}, {'n': 2}, {'n': 120}],
            'rsi_reversal': [{'n': 14, 'oversold': 30, 'overbought': 70}, {'n': 2, 'oversold': 5, 'overbought': 95}],
            'breakout': [{'n': 20}, {'n': 5}, {'n': 120}],
            'bollinger': [{'n': 20, 'k': 2.0}, {'n': 5, 'k': 0.5}, {'n': 120, 'k': 4.0}],
            'volume_breakout': [{'n': 20, 'vol_mult': 1.5}, {'n': 5, 'vol_mult': 1.0}],
        }
        for package_id, kind in PACKAGE_ID_TO_LEGACY_KIND.items():
            manifest = get_builtin_manifest(package_id)
            for params in param_sets[kind]:
                with self.subTest(package_id=package_id, params=params):
                    output = runner.run(df, params, manifest)
                    reference = signal_series(df, kind, params)
                    self.assertEqual(output.signals.tolist(), reference.tolist())
                    self.assertTrue(output.signals.index.equals(df.index))
                    self.assertEqual(output.diagnostics['legacy_kind'], kind)
                    self.assertEqual(output.diagnostics['runner'], 'builtin_legacy')
            # 缺省参数（走 schema 默认值）也必须一致。
            output = runner.run(df, {}, manifest)
            defaults = {key: prop['default'] for key, prop in manifest['params_schema']['properties'].items()}
            self.assertEqual(output.signals.tolist(), signal_series(df, kind, defaults).tolist())

    def test_rsi_reversal_v1_frozen_raw_zero_initialization(self):
        runner = BuiltinLegacyRunner()
        manifest = get_builtin_manifest('builtin.huohuo.rsi_reversal_v1')
        rising = frame([20 + i for i in range(40)])
        falling = frame([60 - i for i in range(40)])
        # 单调上涨：Wilder RSI=100，raw 保持 0.0 初始化 → 全程空仓。
        self.assertEqual(runner.run(rising, {}, manifest).signals.sum(), 0)
        # 单调下跌：RSI=0 低于超卖线 → 持仓。raw=0.0 初始化是冻结契约：
        # 首根 bar avg_loss==0 按 legacy 口径记 RSI=100 → 首根空仓，其后全程持仓。
        falling_signals = runner.run(falling, {}, manifest).signals
        self.assertEqual(falling_signals.tolist(), [0] + [1] * 39)


class DslAuditorTests(unittest.TestCase):
    def audit(self, manifest):
        return Tier1DslAuditor().audit(validate_manifest(manifest))

    def test_ref_negative_offset_is_lookahead_forbidden(self):
        manifest = ir_manifest({}, 'REF(close, -1) > 0')
        with self.assertRaises(DslAuditError) as caught:
            self.audit(manifest)
        self.assertEqual(caught.exception.code, 'LOOKAHEAD_FORBIDDEN')

    def test_delta_negative_offset_is_lookahead_forbidden(self):
        manifest = ir_manifest({}, 'DELTA(close, -2) > 0')
        with self.assertRaises(DslAuditError) as caught:
            self.audit(manifest)
        self.assertEqual(caught.exception.code, 'LOOKAHEAD_FORBIDDEN')

    def test_non_integer_or_non_constant_windows_rejected(self):
        for entry in ('DELTA(close, 0) > 0', 'REF(close, 1.5) > 0', 'SMA(close, 2.5) > 0',
                      'SMA(close, -3) > 0', 'REF(close, $fast) > 0'):
            with self.subTest(entry=entry):
                manifest = ir_manifest({}, entry, params_schema={
                    'type': 'object', 'properties': {'fast': {'type': 'integer', 'default': 2}},
                })
                with self.assertRaises(DslAuditError) as caught:
                    self.audit(manifest)
                self.assertNotEqual(caught.exception.code, 'LOOKAHEAD_FORBIDDEN')

    def test_indicator_cycles_are_rejected(self):
        manifest = ir_manifest({'a': 'MAX(b, 2)', 'b': 'MIN(a, 2)'}, 'a > 0')
        with self.assertRaises(DslAuditError) as caught:
            self.audit(manifest)
        self.assertEqual(caught.exception.code, 'INDICATOR_CYCLE')
        manifest = ir_manifest({'a': 'SMA(a, 2)'}, 'a > 0')
        with self.assertRaises(DslAuditError) as caught:
            self.audit(manifest)
        self.assertEqual(caught.exception.code, 'INDICATOR_CYCLE')

    def test_unknown_functions_variables_and_params_rejected(self):
        cases = ('FOO(close, 2) > 0', 'close > mystery_indicator', 'close > $missing_param',
                 'SMA(close) > 0', 'SMA(close, 2, 3) > 0', 'ATR(high, low, close) > 0')
        for entry in cases:
            with self.subTest(entry=entry):
                with self.assertRaises(DslAuditError):
                    self.audit(ir_manifest({}, entry))

    def test_path_variables_restricted_to_exit(self):
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({'x': 'HIGH_SINCE_ENTRY + 1'}, 'x > 0'))
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({}, 'HIGH_SINCE_ENTRY > close'))
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({'atr': 'ATR(high, low, close, 14)'},
                                   'close > 0', exit='ABS(HIGH_SINCE_ENTRY) > close'))
        program = self.audit(ir_manifest({'atr': 'ATR(high, low, close, 14)'},
                                         'close > SMA(close, 5)',
                                         exit='close < HIGH_SINCE_ENTRY - atr'))
        self.assertTrue(program.uses_path_vars)

    def test_depth_and_node_limits(self):
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({}, 'close > ' + ' + '.join(['1'] * 17)))
        self.audit(ir_manifest({}, 'close > ' + ' + '.join(['1'] * 16)))
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({}, 'close > ' + ' + '.join(['1'] * 250)))
        with self.assertRaises(DslAuditError):
            self.audit(ir_manifest({}, '(' * 17 + 'close > 0' + ')' * 17))

    def test_syntax_injection_rejected(self):
        for entry in ('close > 0; import os', 'close > 0 )', 'close > 0 __import__("os")',
                      'open("x") > 0', 'close @ 3', '$', 'close > 0 and', 'NOT', '1.5.2 > 0'):
            with self.subTest(entry=entry):
                with self.assertRaises(DslAuditError):
                    self.audit(ir_manifest({}, entry))

    def test_auditor_rejects_wrong_timing_and_empty_entry_directly(self):
        manifest = community_manifest()
        manifest['ir_spec']['timing'] = 'whenever'
        with self.assertRaises(DslAuditError):
            Tier1DslAuditor().audit(manifest)
        manifest = community_manifest()
        manifest['ir_spec']['entry'] = '  '
        with self.assertRaises(DslAuditError):
            Tier1DslAuditor().audit(manifest)

    def test_builtin_legacy_manifest_has_nothing_to_audit(self):
        self.assertIsNone(Tier1DslAuditor().audit(get_builtin_manifest('builtin.huohuo.ma_cross')))

    def test_dsl_source_never_uses_dynamic_execution(self):
        package_dir = Path(__file__).resolve().parents[1] / 'sidecar/huohuo/strategies/plugins'
        for path in sorted(package_dir.glob('*.py')):
            source = path.read_text(encoding='utf-8')
            with self.subTest(file=path.name):
                self.assertNotIn('eval(', source)
                self.assertNotIn('exec(', source)
                self.assertNotIn('importlib.', source)
                self.assertNotIn('from importlib', source)
                self.assertNotIn('import importlib', source)
                self.assertNotIn('__import__(', source)


class DeclarativeIRRunnerTests(unittest.TestCase):
    def setUp(self):
        self.runner = DeclarativeIRRunner()

    def signals(self, manifest, df, params=None):
        return self.runner.run(df, params or {}, manifest).signals

    def test_sma_indicator_and_warmup_nan_never_position(self):
        manifest = validate_manifest(ir_manifest({'ma': 'SMA(close, 5)'}, 'close > ma'))
        df = frame([10, 10, 10, 10, 10, 11, 12])
        signals = self.signals(manifest, df)
        self.assertEqual(signals.iloc[:5].tolist(), [0] * 5)
        self.assertEqual(signals.tolist(), [0, 0, 0, 0, 0, 1, 1])
        # 数据不足一个窗口时全程空仓。
        self.assertEqual(self.signals(manifest, frame([10, 11])).tolist(), [0, 0])

    def test_derived_exit_equals_entry_condition(self):
        manifest = validate_manifest(ir_manifest({'ma': 'SMA(close, 5)'}, 'close > ma'))
        df = frame([10, 11, 12, 9, 8, 10.5, 11])
        signals = self.signals(manifest, df)
        expected = (df['close'] > df['close'].rolling(5, min_periods=5).mean()).fillna(False).astype(int)
        self.assertEqual(signals.tolist(), expected.tolist())

    def test_explicit_exit_state_machine(self):
        manifest = validate_manifest(ir_manifest({}, 'close > 10', exit='close <= 9'))
        df = frame([10, 11, 12, 9, 8, 10.5])
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 1, 1, 0, 0, 1])

    def test_boolean_precedence_and_operators(self):
        manifest = validate_manifest(ir_manifest({}, 'close > 10 AND volume > 100'))
        df = frame([10, 11, 12, 9], volumes=[50, 150, 150, 150])
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 1, 1, 0])
        manifest = validate_manifest(ir_manifest({}, 'close > 10 AND volume > 100 OR close < 5'))
        df = frame([10, 11, 4, 12], volumes=[50, 50, 50, 50])
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 0, 1, 0])
        manifest = validate_manifest(ir_manifest({}, 'NOT (close > 10)'))
        df = frame([10, 11, 9])
        self.assertEqual(self.signals(manifest, df).tolist(), [1, 0, 1])
        manifest = validate_manifest(ir_manifest({}, 'close == 11'))
        df = frame([10, 11, 10])
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 1, 0])

    def test_whitelisted_indicator_functions(self):
        cases = [
            ({'e': 'EMA(close, 2)'}, 'e > 2', [1, 2, 3, 4], [0, 0, 1, 1]),
            ({'s': 'STD(close, 2)'}, 's > 0.7', [1, 2, 3, 4], [0, 1, 1, 1]),
            ({'m': 'MAX(close, 3)'}, 'm == 4', [1, 2, 3, 4, 5], [0, 0, 0, 1, 0]),
            ({'n': 'MIN(close, 3)'}, 'n == 2', [1, 2, 3, 4, 5], [0, 0, 0, 1, 0]),
            ({'r': 'REF(close, 2)'}, 'r == 2', [1, 2, 3, 4, 5], [0, 0, 0, 1, 0]),
            ({'d': 'DELTA(close, 2)'}, 'd == 2', [1, 2, 3, 4, 5], [0, 0, 1, 1, 1]),
            ({'a': 'ABS(close - 12)'}, 'a == 2', [10, 13], [1, 0]),
            ({'c': 'CLIP(close, 2, 4)'}, 'c == 4', [1, 3, 5], [0, 0, 1]),
        ]
        for indicators, entry, closes, expected in cases:
            with self.subTest(entry=entry):
                manifest = validate_manifest(ir_manifest(indicators, entry))
                self.assertEqual(self.signals(manifest, frame(closes)).tolist(), expected)

    def test_rsi_wildler_and_atr(self):
        rising = validate_manifest(ir_manifest({'r': 'RSI(close, 3)'}, 'r > 99'))
        self.assertEqual(self.signals(rising, frame([1, 2, 3, 4, 5, 6])).tolist(), [0, 0, 1, 1, 1, 1])
        falling = validate_manifest(ir_manifest({'r': 'RSI(close, 3)'}, 'r < 1'))
        self.assertEqual(self.signals(falling, frame([6, 5, 4, 3, 2, 1])).tolist(), [0, 0, 1, 1, 1, 1])
        flat = validate_manifest(ir_manifest({'r': 'RSI(close, 3)'}, 'r == 100'))
        self.assertEqual(self.signals(flat, frame([5, 5, 5, 5, 5])).tolist(), [0, 0, 1, 1, 1])
        atr = validate_manifest(ir_manifest({'a': 'ATR(high, low, close, 3)'}, 'a == 2'))
        df = frame([10, 10, 10, 10], high_offset=1.0, low_offset=1.0)
        self.assertEqual(self.signals(atr, df).tolist(), [0, 0, 1, 1])

    def test_parameterized_window_and_runtime_window_validation(self):
        schema = {'type': 'object', 'additionalProperties': False, 'properties': {
            'n': {'type': 'integer', 'default': 3, 'minimum': 2, 'maximum': 20, 'title': '窗口'}}}
        manifest = validate_manifest(ir_manifest({'ma': 'SMA(close, $n)'}, 'close > ma', params_schema=schema))
        df = frame([1, 2, 3, 4, 5, 6])
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 0, 1, 1, 1, 1])
        bad_schema = {'type': 'object', 'properties': {
            'n': {'type': 'number', 'default': 2.5, 'minimum': 1, 'maximum': 20, 'title': '窗口'}}}
        bad_manifest = validate_manifest(ir_manifest({'ma': 'SMA(close, $n)'}, 'close > ma', params_schema=bad_schema))
        with self.assertRaises(DslAuditError):
            self.runner.run(df, {}, bad_manifest)

    def test_high_since_entry_trailing_stop_state_machine(self):
        schema = {'type': 'object', 'additionalProperties': False, 'properties': {
            'trail': {'type': 'number', 'default': 1.0, 'minimum': 0.1, 'maximum': 5.0, 'title': '跟踪距离'}}}
        manifest = validate_manifest(ir_manifest(
            {}, 'close > SMA(close, 5)', exit='close < HIGH_SINCE_ENTRY - $trail', params_schema=schema))
        df = frame([10, 10, 10, 10, 10, 11, 12, 12.5, 11.0, 10.5, 12.0])
        # 入场后跟踪高点：t7 峰值 13.5，t8 收盘 11 跌破 12.5 出场；t10 重新金叉入场。
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 0, 0, 0, 0, 1, 1, 1, 0, 0, 1])

    def test_low_since_entry_tracks_running_minimum(self):
        schema = {'type': 'object', 'additionalProperties': False, 'properties': {
            'gap': {'type': 'number', 'default': 2.0, 'minimum': 0.5, 'maximum': 10.0, 'title': '离场距离'}}}
        manifest = validate_manifest(ir_manifest(
            {}, 'close > SMA(close, 3)', exit='close > LOW_SINCE_ENTRY + $gap', params_schema=schema))
        df = frame([10, 10, 10, 11, 12.5])
        # LOW_SINCE_ENTRY 保持入场后的最低低点 10；若误用当根低点 11.5 则 t4 不会离场。
        self.assertEqual(self.signals(manifest, df).tolist(), [0, 0, 0, 1, 0])

    def test_signals_are_causal_and_prefix_stable(self):
        schema = {'type': 'object', 'properties': {
            'trail': {'type': 'number', 'default': 1.0, 'minimum': 0.1, 'maximum': 5.0, 'title': '跟踪距离'}}}
        stateful = validate_manifest(ir_manifest(
            {}, 'close > SMA(close, 5)', exit='close < HIGH_SINCE_ENTRY - $trail', params_schema=schema))
        stateless = validate_manifest(ir_manifest({'ma': 'SMA(close, 5)'}, 'close > ma'))
        df = frame([10, 10, 10, 10, 10, 11, 12, 12.5, 11.0, 10.5, 12.0, 13.0, 12.0])
        for manifest in (stateful, stateless):
            full = self.runner.run(df, {}, manifest)
            for cut in (0, 3, 6, 9, 12):
                with self.subTest(manifest=manifest['package_id'], cut=cut):
                    prefix = self.runner.run(df.iloc[:cut].copy(), {}, manifest)
                    self.assertTrue(full.signals.iloc[:cut].equals(prefix.signals))

    def test_runner_output_contract_and_missing_column(self):
        manifest = validate_manifest(ir_manifest({'ma': 'SMA(close, 5)'}, 'close > ma'))
        df = frame([10 + i for i in range(10)])
        output = self.runner.run(df, {}, manifest)
        self.assertIsInstance(output.signals, pd.Series)
        self.assertTrue(output.signals.index.equals(df.index))
        self.assertEqual(output.signals.dtype.kind, 'i')
        self.assertEqual(set(output.signals.tolist()), {0, 1})
        self.assertIsNone(output.target_weights)
        self.assertEqual(output.diagnostics['runner'], 'tier1_declarative')
        self.assertEqual(output.diagnostics['bars'], 10)
        self.assertEqual(output.diagnostics['exit_mode'], 'stateless')
        volume_manifest = validate_manifest(ir_manifest({}, 'volume > 100'))
        with self.assertRaises(DslAuditError):
            self.runner.run(df[['date', 'open', 'high', 'low', 'close']], {}, volume_manifest)


class RunnerRegistryTests(unittest.TestCase):
    def test_dispatch_by_tier_and_builtin(self):
        registry = RunnerRegistry()
        self.assertIsInstance(registry.get_runner(get_builtin_manifest('builtin.huohuo.ma_cross')), BuiltinLegacyRunner)
        self.assertIsInstance(registry.get_runner(community_manifest()), DeclarativeIRRunner)
        for tier in ('tier2_python_sandbox', 'tier3_external'):
            manifest = community_manifest(tier=tier)
            del manifest['ir_spec']
            with self.assertRaises(Exception) as caught:
                registry.get_runner(manifest)
            self.assertEqual(caught.exception.code, 'UNSUPPORTED_TIER_IN_CURRENT_VERSION')


class InstallerSafetyTests(unittest.TestCase):
    def test_root_and_single_top_dir_manifests_parse(self):
        manifest = community_manifest()
        parsed = parse_hhstrat_zip(build_zip(manifest))
        self.assertEqual(parsed.manifest['package_id'], 'community.test.strategy')
        self.assertEqual(parsed.checksum_sha256, compute_manifest_checksum(manifest))
        self.assertEqual(parsed.manifest['checksum_sha256'], parsed.checksum_sha256)
        nested = parse_hhstrat_zip(build_zip(manifest, manifest_path='pkg/' + MANIFEST_NAME))
        self.assertEqual(nested.checksum_sha256, parsed.checksum_sha256)
        ref = parsed.to_ref()
        self.assertIsInstance(ref, PluginRef)
        self.assertEqual(ref.to_dict()['package_id'], 'community.test.strategy')

    def test_declared_checksum_must_match_content(self):
        manifest = community_manifest(checksum_sha256='a' * 64)
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip(manifest))
        manifest = community_manifest()
        manifest['checksum_sha256'] = compute_manifest_checksum(manifest)
        self.assertEqual(parse_hhstrat_zip(build_zip(manifest)).checksum_sha256, manifest['checksum_sha256'])

    def test_path_traversal_and_symlinks_rejected(self):
        manifest = community_manifest()
        for bad_name in ('../evil.txt', '/abs.txt', '\\\\server.txt', 'C:\\evil.txt', 'pkg/../../evil.txt'):
            with self.subTest(name=bad_name):
                with self.assertRaises(PackageIntegrityError):
                    parse_hhstrat_zip(build_zip(manifest, extra=[(bad_name, 'x')]))
        buffer = io.BytesIO()
        link = zipfile.ZipInfo('link.txt')
        link.external_attr = (0o120000 | 0o777) << 16
        with zipfile.ZipFile(buffer, 'w') as zf:
            zf.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False))
            zf.writestr(link, 'target')
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(buffer.getvalue())

    def test_size_limits_and_bad_archives(self):
        manifest = community_manifest()
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip(manifest, extra=[(f'f{i}.txt', 'x') for i in range(32)]))
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip(manifest, extra=[('big.bin', b'\0' * (2 * 1024 * 1024 + 1))]))
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(b'not a zip at all')
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip('text')
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip({}, raw_manifest='[]'))
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip({}, raw_manifest='{broken json'))
        with self.assertRaises(ManifestInvalidError):
            parse_hhstrat_zip(build_zip({'manifest_version': '9.9'}))

    def test_missing_or_ambiguous_manifest(self):
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip({}, manifest_path='readme.txt'))
        with self.assertRaises(PackageIntegrityError):
            parse_hhstrat_zip(build_zip({}, manifest_path='a/' + MANIFEST_NAME,
                                        extra=[('b/' + MANIFEST_NAME, json.dumps(community_manifest(package_id='community.b.two')))]))

    def test_tier2_and_tier3_packages_rejected_with_forward_contract_code(self):
        for tier in ('tier2_python_sandbox', 'tier3_external'):
            with self.subTest(tier=tier):
                manifest = community_manifest(tier=tier, entrypoint='strategy.main',
                                              runtime_spec={'runtime': 'python'})
                del manifest['ir_spec']
                zip_bytes = build_zip(manifest)
                parsed = parse_hhstrat_zip(zip_bytes)
                self.assertEqual(parsed.manifest['tier'], tier)
                with self.assertRaises(Exception) as caught:
                    TierAuditPipeline().audit(parsed.manifest)
                self.assertEqual(caught.exception.code, 'UNSUPPORTED_TIER_IN_CURRENT_VERSION')

    def test_build_install_preview_shape_and_chinese_summary(self):
        manifest = community_manifest()
        manifest['checksum_sha256'] = compute_manifest_checksum(manifest)
        preview = build_install_preview(manifest, trust_level='local_manual')
        for key in ('package_id', 'version', 'display_name', 'author', 'license', 'tier',
                    'trust_level', 'checksum_sha256', 'risk_tags', 'data_requirements',
                    'params_summary', 'disclaimer', 'summary'):
            self.assertIn(key, preview)
        self.assertEqual(len(preview['params_summary']), 2)
        titles = {item['title'] for item in preview['params_summary']}
        self.assertEqual(titles, {'快均线天数', '慢均线天数'})
        self.assertIn('策略包', preview['summary_text'])
        self.assertIn(manifest['checksum_sha256'], preview['summary_text'])
        with self.assertRaises(ParamsInvalidError):
            build_install_preview(manifest, trust_level='enterprise_signed_extra')


class RegistryLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.store = make_store(self.root)
        self.plugins_dir = self.root / 'plugins'
        self.registry = StrategyPluginRegistry(self.store, plugins_dir=self.plugins_dir, clock=lambda: 1759276800.0)
        self.zip_bytes = build_zip(community_manifest())

    def tearDown(self):
        self.store.close()
        self.tmp.cleanup()

    def test_preview_then_commit_persists_row_file_and_audit(self):
        preview = self.registry.preview_install_zip('alice', self.zip_bytes)
        self.assertEqual(preview['trust_level'], 'local_manual')
        view = self.registry.commit_install_zip('alice', self.zip_bytes)
        self.assertEqual(view['status'], 'installed')
        self.assertEqual(view['trust_level'], 'local_manual')
        row = self.store._connect().execute(
            "SELECT * FROM strategy_plugins WHERE principal='alice'").fetchone()
        self.assertIsNotNone(row)
        self.assertEqual(json.loads(row['manifest_json'])['checksum_sha256'], view['checksum_sha256'])
        manifest_file = self.plugins_dir / 'community.test.strategy' / '1.0.0' / MANIFEST_NAME
        self.assertTrue(manifest_file.exists())
        self.assertEqual(json.loads(manifest_file.read_text())['package_id'], 'community.test.strategy')
        actions = [item['action'] for item in audit_rows(self.store, 'alice')]
        self.assertIn('install', actions)
        body = json.loads(audit_rows(self.store, 'alice')[0]['body'])
        self.assertEqual(body['package_id'], 'community.test.strategy')
        self.assertNotIn(str(self.plugins_dir), audit_rows(self.store, 'alice')[0]['body'])

    def test_duplicate_install_and_builtin_namespace_conflict(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        with self.assertRaises(PluginConflictError):
            self.registry.preview_install_zip('alice', self.zip_bytes)
        with self.assertRaises(PluginConflictError):
            self.registry.commit_install_zip('alice', self.zip_bytes)
        builtin_zip = build_zip(community_manifest(package_id='builtin.huohuo.momentum'))
        with self.assertRaises(PluginConflictError):
            self.registry.preview_install_zip('alice', builtin_zip)

    def test_same_version_different_content_conflicts_after_uninstall(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        self.registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        changed = community_manifest(display_name='内容被换了')
        with self.assertRaises(PluginConflictError):
            self.registry.commit_install_zip('alice', build_zip(changed))

    def test_reinstall_same_content_after_uninstall(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        result = self.registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        self.assertTrue(result['files_removed'])
        view = self.registry.commit_install_zip('alice', self.zip_bytes)
        self.assertEqual(view['status'], 'installed')
        self.assertGreaterEqual(view['revision'], 3)
        self.assertTrue((self.plugins_dir / 'community.test.strategy' / '1.0.0' / MANIFEST_NAME).exists())

    def test_set_status_enable_disable_and_builtin_protection(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        disabled = self.registry.set_status('alice', 'community.test.strategy', '1.0.0', 'disabled')
        self.assertEqual(disabled['status'], 'disabled')
        self.assertEqual(disabled['revision'], 2)
        enabled = self.registry.set_status('alice', 'community.test.strategy', '1.0.0', 'installed')
        self.assertEqual(enabled['revision'], 3)
        actions = [item['action'] for item in audit_rows(self.store, 'alice')]
        self.assertEqual(actions.count('status_change'), 2)
        with self.assertRaises(PluginConflictError):
            self.registry.set_status('alice', 'builtin.huohuo.ma_cross', '1.0.0', 'disabled')
        with self.assertRaises(ParamsInvalidError):
            self.registry.set_status('alice', 'community.test.strategy', '1.0.0', 'quarantined')
        with self.assertRaises(StrategyPluginError):
            self.registry.set_status('alice', 'community.missing.package', '1.0.0', 'disabled')

    def test_uninstall_reference_protection_and_cleanup(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        manifest = json.loads((self.plugins_dir / 'community.test.strategy' / '1.0.0' / MANIFEST_NAME).read_text())
        self.store._connect().execute(
            "INSERT INTO strategy_documents VALUES('alice', 'strategies', 'STR_ref', ?)",
            (json.dumps({'id': 'STR_ref', 'plugin_ref': {'package_id': 'community.test.strategy',
                                                         'version': '1.0.0', 'tier': 'tier1_declarative',
                                                         'checksum_sha256': manifest['checksum_sha256']}}),))
        result = self.registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        self.assertEqual(result['files_removed'], False)
        self.assertEqual(result['preserved_for_references'], True)
        self.assertTrue((self.plugins_dir / 'community.test.strategy' / '1.0.0' / MANIFEST_NAME).exists())
        row = self.store._connect().execute(
            "SELECT status FROM strategy_plugins WHERE principal='alice'").fetchone()
        self.assertEqual(row['status'], 'uninstalled')
        # 引用消失后再次卸载 → 物理清理。
        self.store._connect().execute(
            "UPDATE strategy_documents SET document='{}' WHERE principal='alice' AND id='STR_ref'")
        result = self.registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        self.assertEqual(result['files_removed'], True)
        self.assertFalse((self.plugins_dir / 'community.test.strategy' / '1.0.0').exists())
        actions = [item['action'] for item in audit_rows(self.store, 'alice')]
        self.assertIn('uninstall', actions)

    def test_uninstall_without_plugins_dir_keeps_database_only(self):
        registry = StrategyPluginRegistry(self.store, clock=lambda: 1759276800.0)
        registry.commit_install_zip('alice', self.zip_bytes)
        result = registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        self.assertEqual(result['files_removed'], False)
        self.assertEqual(result['preserved_for_references'], False)

    def test_builtin_cannot_be_uninstalled(self):
        with self.assertRaises(PluginConflictError):
            self.registry.uninstall('alice', 'builtin.huohuo.ma_cross', '1.0.0')

    def test_principal_isolation(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        bob_view = self.registry.list_plugins('bob')
        self.assertEqual(len(bob_view), 7)
        self.assertTrue(all(item['trust_level'] == 'builtin' for item in bob_view))
        self.assertIsNone(self.registry.get_plugin('bob', 'community.test.strategy'))
        self.registry.commit_install_zip('bob', self.zip_bytes)
        self.assertIsNotNone(self.registry.get_plugin('bob', 'community.test.strategy'))
        # bob 只能操作自己的安装；alice 与 bob 的记录互不串号。
        alice_rows = self.store._connect().execute(
            "SELECT count(*) FROM strategy_plugins WHERE principal='alice'").fetchone()[0]
        self.assertEqual(alice_rows, 1)
        bob_audits = audit_rows(self.store, 'bob')
        self.assertEqual([item['action'] for item in bob_audits], ['install'])

    def test_list_and_get_include_uninstalled_optionally(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        self.registry.uninstall('alice', 'community.test.strategy', '1.0.0')
        default_view = self.registry.list_plugins('alice')
        self.assertNotIn('community.test.strategy', [item['package_id'] for item in default_view])
        full_view = self.registry.list_plugins('alice', include_uninstalled=True)
        found = [item for item in full_view if item['package_id'] == 'community.test.strategy']
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]['status'], 'uninstalled')

    def test_get_plugin_selects_latest_version(self):
        self.registry.commit_install_zip('alice', self.zip_bytes)
        self.registry.commit_install_zip('alice', build_zip(community_manifest(version='2.0.0')))
        latest = self.registry.get_plugin('alice', 'community.test.strategy')
        self.assertEqual(latest['version'], '2.0.0')
        pinned = self.registry.get_plugin('alice', 'community.test.strategy', version='1.0.0')
        self.assertEqual(pinned['version'], '1.0.0')
        self.assertIsNone(self.registry.get_plugin('alice', 'community.test.strategy', version='9.9.9'))

    def test_export_is_deterministic_and_roundtrips(self):
        builtin_bytes = self.registry.export_plugin_zip('alice', 'builtin.huohuo.ma_cross')
        self.assertEqual(builtin_bytes, self.registry.export_plugin_zip('bob', 'builtin.huohuo.ma_cross'))
        parsed = parse_hhstrat_zip(builtin_bytes)
        self.assertEqual(parsed.manifest, get_builtin_manifest('builtin.huohuo.ma_cross'))
        self.registry.commit_install_zip('alice', self.zip_bytes)
        first = self.registry.export_plugin_zip('alice', 'community.test.strategy')
        second = self.registry.export_plugin_zip('alice', 'community.test.strategy')
        self.assertEqual(first, second)
        parsed_export = parse_hhstrat_zip(first)
        self.assertEqual(parsed_export.checksum_sha256,
                         self.registry.get_plugin('alice', 'community.test.strategy')['checksum_sha256'])
        self.registry.commit_install_zip('bob', first)
        self.assertEqual(self.registry.export_plugin_zip('bob', 'community.test.strategy'), first)
        with self.assertRaises(StrategyPluginError):
            self.registry.export_plugin_zip('carol', 'community.test.strategy')

    def test_preview_rejects_tier2_before_any_write(self):
        manifest = community_manifest(tier='tier2_python_sandbox', entrypoint='strategy.main',
                                      runtime_spec={'runtime': 'python'})
        del manifest['ir_spec']
        with self.assertRaises(Exception) as caught:
            self.registry.preview_install_zip('alice', build_zip(manifest))
        self.assertEqual(caught.exception.code, 'UNSUPPORTED_TIER_IN_CURRENT_VERSION')
        self.assertEqual(self.store._connect().execute('SELECT count(*) FROM strategy_plugins').fetchone()[0], 0)
        self.assertFalse(self.plugins_dir.exists() and any(self.plugins_dir.iterdir()))


class ContractTypeTests(unittest.TestCase):
    def test_plugin_ref_is_frozen_and_serializes(self):
        ref = PluginRef(package_id='community.x', version='1.0.0', tier='tier1_declarative', checksum_sha256='a' * 64)
        with self.assertRaises(Exception):
            ref.package_id = 'other'
        self.assertEqual(ref.to_dict(), {
            'package_id': 'community.x', 'version': '1.0.0',
            'tier': 'tier1_declarative', 'checksum_sha256': 'a' * 64,
        })

    def test_strategy_slice_context_physically_bounds_bars(self):
        source = [{'close': 1}, {'close': 2}, {'close': 3}, {'close': 4}]
        context = StrategySliceContext(symbol='600000', as_of_index=1, bars=source, params={})
        sliced = context.bars_up_to_cursor()
        self.assertEqual(sliced, [{'close': 1}, {'close': 2}])
        sliced.append({'close': 99})
        self.assertEqual(len(source), 4)
        frame_source = frame([1, 2, 3, 4])
        frame_context = StrategySliceContext(symbol='600000', as_of_index=1, bars=frame_source, params={})
        sliced_frame = frame_context.bars_up_to_cursor()
        self.assertEqual(len(sliced_frame), 2)
        self.assertTrue(sliced_frame.equals(frame_source.iloc[:2]))
        self.assertEqual(StrategySliceContext(symbol='x', as_of_index=0, bars=None, params={}).bars_up_to_cursor(), [])


if __name__ == '__main__':
    unittest.main()
