# -*- coding: utf-8 -*-
"""huohuo-strategy.manifest.json v1.0 严格校验、规范校验和与 params_schema 校验。

校验原则：闭集字段、严格类型（bool 绝不当作 int/number）、越界即拒绝。
多态预留字段（entrypoint / runtime_spec / signature 等）只过结构校验，
执行能力由 TierAuditPipeline 按 tier 分流（Tier 2/3 当前版本拒绝执行）。
"""

from __future__ import annotations

import copy
import hashlib
import json
import math
import re
from typing import Any

from .contracts import (
    ManifestInvalidError,
    ParamsInvalidError,
    TIER1_DECLARATIVE,
    VALID_TIERS,
)

MANIFEST_VERSION = '1.0'
MANIFEST_FILENAME = 'huohuo-strategy.manifest.json'
TIMING_CLOSE_NEXT_OPEN = 'evaluate_at_close_execute_next_open'

_PACKAGE_ID_RE = re.compile(r'^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,5}$')
_VERSION_RE = re.compile(r'^\d+\.\d+\.\d+([.-][0-9A-Za-z.-]+)?$')
_CHECKSUM_RE = re.compile(r'^[0-9a-f]{64}$')
_IDENTIFIER_RE = re.compile(r'^[A-Za-z_][A-Za-z0-9_]*$')

_PARAM_TYPES = ('integer', 'number', 'boolean', 'string')
_CROSS_OPS = ('lt', 'le', 'gt', 'ge', 'eq', 'ne')
_ASSET_CLASSES = ('cn_a_share', 'cn_equity_etf')
_UNIVERSE_MODES = ('fixed_basket', 'asset_pool', 'basket_or_pool')

REQUIRED_KEYS = (
    'manifest_version', 'package_id', 'version', 'display_name', 'summary',
    'author', 'license', 'tier', 'disclaimer', 'params_schema',
)
OPTIONAL_KEYS = (
    'checksum_sha256', 'signature', 'entrypoint', 'runtime_spec', 'risk_tags',
    'supported_asset_classes', 'universe_mode', 'data_requirements',
    'execution_model', 'evolution_spec', 'ir_spec', 'legacy_kind',
)
KNOWN_KEYS = frozenset(REQUIRED_KEYS) | frozenset(OPTIONAL_KEYS)

_DATA_REQUIREMENT_KEYS = (
    'frequency', 'fields', 'requires_volume_verified', 'min_warmup_bars', 'adjustment',
)
_DATA_REQUIREMENT_EXTRA_KEYS = ('fundamental_fields',)


def _fail(message: str) -> None:
    raise ManifestInvalidError(message)


def _type_error(param_type: Any, value: Any, name: str) -> str | None:
    """严格类型判定：bool 绝不匹配 integer/number，返回错误消息或 None。"""

    if param_type == 'integer':
        if type(value) is not int:
            return f'参数 {name} 必须为整数'
    elif param_type == 'number':
        if type(value) is bool or type(value) not in (int, float) or not math.isfinite(value):
            return f'参数 {name} 必须为有限数值'
    elif param_type == 'boolean':
        if type(value) is not bool:
            return f'参数 {name} 必须为布尔值'
    elif param_type == 'string':
        if not isinstance(value, str):
            return f'参数 {name} 必须为字符串'
    else:
        return f'参数 {name} 的类型定义无效'
    return None


def _validate_data_requirements(value: Any) -> None:
    if not isinstance(value, dict):
        _fail('data_requirements 必须为对象')
    unknown = sorted(set(value) - set(_DATA_REQUIREMENT_KEYS) - set(_DATA_REQUIREMENT_EXTRA_KEYS))
    if unknown:
        _fail(f'data_requirements 含未知字段：{"、".join(unknown)}')
    missing = [key for key in _DATA_REQUIREMENT_KEYS if key not in value]
    if missing:
        _fail(f'data_requirements 缺少字段：{"、".join(missing)}')
    if not isinstance(value['frequency'], str) or not value['frequency'].strip():
        _fail('data_requirements.frequency 必须为非空字符串')
    fields = value['fields']
    if not isinstance(fields, list) or not fields or any(not isinstance(x, str) or not x.strip() for x in fields):
        _fail('data_requirements.fields 必须为非空字符串列表')
    if type(value['requires_volume_verified']) is not bool:
        _fail('data_requirements.requires_volume_verified 必须为布尔值')
    warmup = value['min_warmup_bars']
    if type(warmup) is not int or warmup < 0:
        _fail('data_requirements.min_warmup_bars 必须为非负整数')
    if not isinstance(value['adjustment'], str) or not value['adjustment'].strip():
        _fail('data_requirements.adjustment 必须为非空字符串')
    fundamental = value.get('fundamental_fields')
    if fundamental is not None and (not isinstance(fundamental, list) or any(not isinstance(x, str) for x in fundamental)):
        _fail('data_requirements.fundamental_fields 必须为字符串列表')


def _validate_params_schema(schema: Any) -> None:
    if not isinstance(schema, dict):
        _fail('params_schema 必须为对象')
    unknown = sorted(set(schema) - {'type', 'additionalProperties', 'required', 'properties', 'cross_constraints'})
    if unknown:
        _fail(f'params_schema 含未知字段：{"、".join(unknown)}')
    if schema.get('type') != 'object':
        _fail('params_schema.type 必须为 object')
    if schema.get('additionalProperties', False) is not False:
        _fail('params_schema.additionalProperties 必须为 false')
    properties = schema.get('properties')
    if not isinstance(properties, dict):
        _fail('params_schema.properties 必须为对象')
    for name, prop in properties.items():
        if not isinstance(name, str) or not _IDENTIFIER_RE.match(name):
            _fail(f'参数名无效：{name!r}')
        if not isinstance(prop, dict):
            _fail(f'参数 {name} 的定义必须为对象')
        prop_unknown = sorted(set(prop) - {'type', 'default', 'minimum', 'maximum', 'enum', 'title'})
        if prop_unknown:
            _fail(f'参数 {name} 含未知字段：{"、".join(prop_unknown)}')
        param_type = prop.get('type')
        if param_type not in _PARAM_TYPES:
            _fail(f'参数 {name} 的 type 必须为 {"、".join(_PARAM_TYPES)} 之一')
        if 'default' in prop:
            message = _type_error(param_type, prop['default'], name)
            if message:
                _fail(f'参数 {name} 的 default 与声明类型不符')
        if param_type in ('integer', 'number'):
            for bound in ('minimum', 'maximum'):
                if bound in prop:
                    value = prop[bound]
                    if type(value) is bool or type(value) not in (int, float) or not math.isfinite(value):
                        _fail(f'参数 {name} 的 {bound} 必须为有限数值')
            if 'minimum' in prop and 'maximum' in prop and prop['minimum'] > prop['maximum']:
                _fail(f'参数 {name} 的 minimum 不能大于 maximum')
        if 'enum' in prop:
            enum = prop['enum']
            if not isinstance(enum, list) or not enum:
                _fail(f'参数 {name} 的 enum 必须为非空列表')
            for item in enum:
                if _type_error(param_type, item, name):
                    _fail(f'参数 {name} 的 enum 取值与声明类型不符')
        if 'title' in prop and (not isinstance(prop['title'], str) or not prop['title'].strip() or len(prop['title']) > 80):
            _fail(f'参数 {name} 的 title 必须为 1-80 字符')
    required = schema.get('required')
    if required is not None:
        if not isinstance(required, list) or any(x not in properties for x in required):
            _fail('params_schema.required 必须为已定义参数名的列表')
    cross = schema.get('cross_constraints')
    if cross is not None:
        if not isinstance(cross, list):
            _fail('params_schema.cross_constraints 必须为列表')
        for item in cross:
            if not isinstance(item, dict) or set(item) != {'op', 'left', 'right', 'message'}:
                _fail('cross_constraints 每项必须且只能含 op、left、right、message')
            if item['op'] not in _CROSS_OPS:
                _fail(f'不支持的跨字段约束运算：{item["op"]}')
            if item['left'] not in properties or item['right'] not in properties:
                _fail('cross_constraints 引用了未定义的参数')
            if not isinstance(item['message'], str) or not item['message'].strip():
                _fail('cross_constraints.message 必须为非空字符串')


def _validate_ir_spec(ir: Any) -> None:
    if not isinstance(ir, dict):
        _fail('ir_spec 必须为对象')
    unknown = sorted(set(ir) - {'indicators', 'entry', 'exit', 'timing'})
    if unknown:
        _fail(f'ir_spec 含未知字段：{"、".join(unknown)}')
    indicators = ir.get('indicators')
    if not isinstance(indicators, dict) or len(indicators) > 32:
        _fail('ir_spec.indicators 必须为最多 32 项的对象')
    for name, expr in indicators.items():
        if not isinstance(name, str) or not _IDENTIFIER_RE.match(name):
            _fail(f'指标名无效：{name!r}')
        if not isinstance(expr, str) or not expr.strip():
            _fail(f'指标 {name} 的表达式不能为空')
    entry = ir.get('entry')
    if not isinstance(entry, str) or not entry.strip():
        _fail('ir_spec.entry 必须为非空表达式')
    exit_value = ir.get('exit')
    if exit_value is not None and not isinstance(exit_value, str):
        _fail('ir_spec.exit 必须为字符串或省略')
    if ir.get('timing') != TIMING_CLOSE_NEXT_OPEN:
        _fail(f'ir_spec.timing 必须为 {TIMING_CLOSE_NEXT_OPEN}')


def validate_manifest(raw: Any) -> dict:
    """严格校验 manifest v1.0；返回深拷贝，不共享调用方对象。"""

    if not isinstance(raw, dict):
        _fail('manifest 必须为 JSON 对象')
    unknown = sorted(set(raw) - KNOWN_KEYS)
    if unknown:
        _fail(f'manifest 含未知字段：{"、".join(unknown)}')
    missing = [key for key in REQUIRED_KEYS if key not in raw]
    if missing:
        _fail(f'manifest 缺少必填字段：{"、".join(missing)}')
    if raw['manifest_version'] != MANIFEST_VERSION:
        _fail(f'manifest_version 必须为 {MANIFEST_VERSION}')
    package_id = raw['package_id']
    if not isinstance(package_id, str) or len(package_id) > 80 or not _PACKAGE_ID_RE.match(package_id):
        _fail('package_id 必须为 2-6 段小写点分标识且总长不超过 80')
    version = raw['version']
    if not isinstance(version, str) or not _VERSION_RE.match(version):
        _fail('version 必须为语义化版本（如 1.0.0 或 1.0.0-rc.1）')
    display_name = raw['display_name']
    if not isinstance(display_name, str) or not 1 <= len(display_name) <= 80:
        _fail('display_name 必须为 1-80 字符')
    summary = raw['summary']
    if not isinstance(summary, str) or not 1 <= len(summary) <= 400:
        _fail('summary 必须为 1-400 字符')
    author = raw['author']
    if not isinstance(author, dict) or not isinstance(author.get('name'), str) or not author['name'].strip():
        _fail('author 必须包含非空 name')
    license_value = raw['license']
    if not isinstance(license_value, str) or not license_value.strip():
        _fail('license 必须为非空字符串')
    tier = raw['tier']
    if tier not in VALID_TIERS:
        _fail(f'tier 必须为 {"、".join(VALID_TIERS)} 之一')
    disclaimer = raw['disclaimer']
    if not isinstance(disclaimer, str) or not disclaimer.strip():
        _fail('disclaimer 必须为非空字符串')
    checksum = raw.get('checksum_sha256')
    if checksum is not None and (not isinstance(checksum, str) or not _CHECKSUM_RE.match(checksum)):
        _fail('checksum_sha256 必须为 64 位小写十六进制')
    signature = raw.get('signature')
    if signature is not None and not isinstance(signature, str):
        _fail('signature 必须为字符串或 null')
    entrypoint = raw.get('entrypoint')
    if entrypoint is not None and (not isinstance(entrypoint, str) or not entrypoint.strip()):
        _fail('entrypoint 必须为非空字符串或省略')
    for key in ('runtime_spec', 'evolution_spec', 'execution_model'):
        if raw.get(key) is not None and not isinstance(raw[key], dict):
            _fail(f'{key} 必须为对象或省略')
    risk_tags = raw.get('risk_tags')
    if risk_tags is not None and (not isinstance(risk_tags, list) or any(not isinstance(x, str) for x in risk_tags)):
        _fail('risk_tags 必须为字符串列表或省略')
    asset_classes = raw.get('supported_asset_classes')
    if asset_classes is not None and (not isinstance(asset_classes, list) or any(x not in _ASSET_CLASSES for x in asset_classes)):
        _fail('supported_asset_classes 仅允许 cn_a_share、cn_equity_etf')
    universe = raw.get('universe_mode')
    if universe is not None and universe not in _UNIVERSE_MODES:
        _fail(f'universe_mode 必须为 {"、".join(_UNIVERSE_MODES)} 之一')
    if raw.get('data_requirements') is not None:
        _validate_data_requirements(raw['data_requirements'])
    legacy_kind = raw.get('legacy_kind')
    if legacy_kind is not None:
        if not package_id.startswith('builtin.'):
            _fail('legacy_kind 仅允许 builtin 内置包声明')
        if not isinstance(legacy_kind, str) or not legacy_kind.strip():
            _fail('legacy_kind 必须为非空字符串')
    _validate_params_schema(raw['params_schema'])
    ir_spec = raw.get('ir_spec')
    if tier == TIER1_DECLARATIVE:
        if ir_spec is None:
            if not (package_id.startswith('builtin.') and isinstance(legacy_kind, str) and legacy_kind.strip()):
                _fail('tier1_declarative 必须提供有效 ir_spec（内置 legacy 包需声明 legacy_kind）')
        else:
            _validate_ir_spec(ir_spec)
    elif ir_spec is not None:
        _fail('仅 tier1_declarative 可声明 ir_spec')
    return copy.deepcopy(raw)


def compute_manifest_checksum(manifest: dict) -> str:
    """剔除 checksum_sha256 与 signature 后对规范化 JSON 计算 SHA-256。"""

    payload = {key: value for key, value in manifest.items() if key not in ('checksum_sha256', 'signature')}
    raw = json.dumps(payload, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return hashlib.sha256(raw.encode('utf-8')).hexdigest()


def validate_params(params_schema: dict, params: Any) -> dict:
    """按 params_schema 填充默认值并严格校验；不合法抛 ParamsInvalidError。"""

    if params is None:
        params = {}
    if not isinstance(params, dict):
        raise ParamsInvalidError('参数必须为对象')
    if not isinstance(params_schema, dict) or not isinstance(params_schema.get('properties'), dict):
        raise ParamsInvalidError('params_schema.properties 无效')
    properties = params_schema['properties']
    unknown = sorted(set(params) - set(properties))
    if unknown:
        raise ParamsInvalidError(f'未知参数：{"、".join(unknown)}')
    result: dict[str, Any] = {}
    for name, prop in properties.items():
        if name in params:
            value = params[name]
        elif 'default' in prop:
            value = prop['default']
        else:
            raise ParamsInvalidError(f'缺少参数 {name} 且无默认值')
        param_type = prop.get('type')
        message = _type_error(param_type, value, name)
        if message:
            raise ParamsInvalidError(message)
        if param_type in ('integer', 'number'):
            if 'minimum' in prop and value < prop['minimum']:
                raise ParamsInvalidError(f'参数 {name} 不能小于 {prop["minimum"]}')
            if 'maximum' in prop and value > prop['maximum']:
                raise ParamsInvalidError(f'参数 {name} 不能大于 {prop["maximum"]}')
        if 'enum' in prop and value not in prop['enum']:
            raise ParamsInvalidError(f'参数 {name} 不在允许的取值范围内')
        result[name] = value
    for item in params_schema.get('cross_constraints') or []:
        left = result.get(item['left'])
        right = result.get(item['right'])
        if left is None or right is None:
            continue
        op = item['op']
        satisfied = {
            'lt': left < right, 'le': left <= right, 'gt': left > right,
            'ge': left >= right, 'eq': left == right, 'ne': left != right,
        }[op]
        if not satisfied:
            raise ParamsInvalidError(item['message'])
    return result