# -*- coding: utf-8 -*-
"""6+1 个官方内置策略包：与 six-rules-v1 旧规则完全对齐。

规则参数表与 validation.RULES、语义文案与 RULE_SEMANTICS、中文名与
confirmation.RULE_NAMES 保持一致（tests/test_strategy_plugins.py 强制断言对齐）。
本模块刻意不在导入期拉起 validation 重依赖链，避免 A2/A3 集成时产生循环导入。
"""

from __future__ import annotations

from typing import Any

from ..confirmation import PARAM_NAMES, RULE_NAMES
from .contracts import TIER1_DECLARATIVE
from .manifest import compute_manifest_checksum, validate_manifest

# 与 sidecar/huohuo/strategies/validation.py 的 RULES 逐项一致（(默认值, 下界, 上界)）。
_LEGACY_RULES: dict[str, dict[str, tuple]] = {
    'ma_cross': {'fast': (5, 2, 30), 'slow': (20, 5, 120)},
    'momentum': {'n': (10, 2, 120)},
    'breakout': {'n': (20, 5, 120)},
    'rsi_reversal': {'n': (14, 2, 60), 'oversold': (30, 5, 45), 'overbought': (70, 55, 95)},
    'bollinger': {'n': (20, 5, 120), 'k': (2.0, 0.5, 4.0)},
    'volume_breakout': {'n': (20, 5, 120), 'vol_mult': (1.5, 1.0, 5.0)},
}

# 与 validation.RULE_SEMANTICS 逐字一致。
_LEGACY_SEMANTICS: dict[str, str] = {
    'ma_cross': '快均线严格大于慢均线持多；相等/预热空仓',
    'momentum': '收盘严格大于n根前收盘持多；相等/预热空仓',
    'rsi_reversal': 'Wilder RSI低于超卖线持多，其余含中间区间空仓；超买线不改变中间区间行为',
    'breakout': '收盘突破前n根最高价买入，跌破前n根最低价退出；中间/相等保持；窗口shift(1)',
    'bollinger': '收盘低于均线减k倍样本标准差(ddof=1)买入，高于均线退出；中间/相等保持',
    'volume_breakout': '前n根上轨突破且量严格大于前n根均量乘倍数买入，跌下轨退出；中间保持；量单位须核验',
}

_AUTHOR = {'name': '火火投研伙伴'}
_LICENSE = 'PolyForm-Noncommercial-1.0.0'
_DISCLAIMER = '研究与历史模拟模板，不构成投资建议或收益承诺。'
# 默认参数下的预热根数（滚动窗口 + shift 的最短有效数据需求，仅提示用）。
_WARMUP_BARS = {'ma_cross': 20, 'momentum': 11, 'rsi_reversal': 15, 'breakout': 21, 'bollinger': 20, 'volume_breakout': 21}


def _params_schema_for(kind: str) -> dict:
    properties: dict[str, Any] = {}
    for key, (default, low, high) in _LEGACY_RULES[kind].items():
        properties[key] = {
            'type': 'integer' if isinstance(default, int) else 'number',
            'default': default,
            'minimum': low,
            'maximum': high,
            'title': PARAM_NAMES.get(key, key),
        }
    schema: dict[str, Any] = {'type': 'object', 'additionalProperties': False, 'properties': properties}
    if kind == 'ma_cross':
        schema['cross_constraints'] = [{
            'op': 'lt', 'left': 'fast', 'right': 'slow',
            'message': '快均线天数必须小于慢均线天数',
        }]
    return schema


def _manifest_for(package_id: str, kind: str, *, display_name: str, universe_mode: str,
                  asset_classes: list, requires_volume: bool) -> dict:
    fields = ['open', 'high', 'low', 'close']
    if requires_volume or kind == 'volume_breakout':
        fields = ['open', 'high', 'low', 'close', 'volume']
    manifest: dict[str, Any] = {
        'manifest_version': '1.0',
        'package_id': package_id,
        'version': '1.0.0',
        'display_name': display_name,
        'summary': _LEGACY_SEMANTICS[kind],
        'author': dict(_AUTHOR),
        'license': _LICENSE,
        'tier': TIER1_DECLARATIVE,
        'signature': None,
        'risk_tags': ['long_only'],
        'supported_asset_classes': list(asset_classes),
        'universe_mode': universe_mode,
        'data_requirements': {
            'frequency': '1d',
            'fields': fields,
            'requires_volume_verified': bool(requires_volume),
            'min_warmup_bars': _WARMUP_BARS[kind],
            'adjustment': 'qfq',
        },
        'execution_model': {
            'signal_type': 'binary_position',
            'rebalance_cadence': 'daily_signal_next_open',
            'supports_t_plus_1': True,
        },
        'ir_spec': None,
        'legacy_kind': kind,
        'params_schema': _params_schema_for(kind),
        'disclaimer': _DISCLAIMER,
    }
    manifest['checksum_sha256'] = compute_manifest_checksum(manifest)
    return validate_manifest(manifest)


BUILTIN_MANIFESTS: dict[str, dict] = {
    'builtin.huohuo.ma_cross': _manifest_for(
        'builtin.huohuo.ma_cross', 'ma_cross', display_name=RULE_NAMES['ma_cross'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=False),
    'builtin.huohuo.momentum': _manifest_for(
        'builtin.huohuo.momentum', 'momentum', display_name=RULE_NAMES['momentum'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=False),
    # 历史 rsi_reversal 的 raw=0.0 初始化契约冻结为兼容包（见 legacy/strategies_01.py）。
    'builtin.huohuo.rsi_reversal_v1': _manifest_for(
        'builtin.huohuo.rsi_reversal_v1', 'rsi_reversal', display_name=RULE_NAMES['rsi_reversal'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=False),
    'builtin.huohuo.breakout': _manifest_for(
        'builtin.huohuo.breakout', 'breakout', display_name=RULE_NAMES['breakout'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=False),
    'builtin.huohuo.bollinger': _manifest_for(
        'builtin.huohuo.bollinger', 'bollinger', display_name=RULE_NAMES['bollinger'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=False),
    'builtin.huohuo.volume_breakout': _manifest_for(
        'builtin.huohuo.volume_breakout', 'volume_breakout', display_name=RULE_NAMES['volume_breakout'],
        universe_mode='basket_or_pool', asset_classes=['cn_a_share', 'cn_equity_etf'], requires_volume=True),
    # 动态资产池 v1：单标的信号沿用 momentum，池级排序/等权由策略层装配（A2/A3）。
    'builtin.huohuo.asset_pool_momentum_v1': _manifest_for(
        'builtin.huohuo.asset_pool_momentum_v1', 'momentum', display_name='动态资产池动量 v1',
        universe_mode='asset_pool', asset_classes=['cn_a_share'], requires_volume=False),
}

# 旧规则 kind → 规范内置包 ID（6 条旧规则一一对应）。
LEGACY_KIND_TO_PACKAGE_ID: dict[str, str] = {
    'ma_cross': 'builtin.huohuo.ma_cross',
    'momentum': 'builtin.huohuo.momentum',
    'rsi_reversal': 'builtin.huohuo.rsi_reversal_v1',
    'breakout': 'builtin.huohuo.breakout',
    'bollinger': 'builtin.huohuo.bollinger',
    'volume_breakout': 'builtin.huohuo.volume_breakout',
}

# 内置包 ID → 旧规则 kind（含资产池包，其单标的信号沿用 momentum）。
PACKAGE_ID_TO_LEGACY_KIND: dict[str, str] = {
    **{package_id: kind for kind, package_id in LEGACY_KIND_TO_PACKAGE_ID.items()},
    'builtin.huohuo.asset_pool_momentum_v1': 'momentum',
}


def get_builtin_manifest(package_id: str) -> dict:
    """返回内置包 manifest 深拷贝；未知 ID 抛 KeyError。"""

    import copy

    manifest = BUILTIN_MANIFESTS[package_id]
    return copy.deepcopy(manifest)