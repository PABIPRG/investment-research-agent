# -*- coding: utf-8 -*-
"""Schema 驱动的数据源配置：校验、脱敏与合并。

所有字段行为由 ``ProviderMeta.config_schema`` 声明驱动，不硬编码字段名；
秘密字段（``secret=True``）绝不以明文返回给 UI、审计或日志。
"""

from __future__ import annotations

from typing import Any, Iterable
from urllib.parse import urlsplit

from ..contracts import Invalid
from .contracts import (
    PROVIDER_KINDS,
    SUPPORTED_PROVIDER_KINDS,
    ProviderMeta,
    UnsupportedProviderKindError,
)

_FIELD_TYPES = ("string", "url", "integer", "boolean", "select")


def validate_provider_kind(kind: str) -> str:
    """校验数据源类型；已知但当前版本未放开的类型抛结构化错误。"""

    if not isinstance(kind, str) or kind not in PROVIDER_KINDS:
        raise Invalid("不支持的数据源类型")
    if kind not in SUPPORTED_PROVIDER_KINDS:
        raise UnsupportedProviderKindError(kind)
    return kind


def secret_field_names(meta: ProviderMeta) -> frozenset[str]:
    return meta.secret_fields()


def _has_value(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(value.strip())
    return True


def is_configured(meta: ProviderMeta, config: dict[str, Any]) -> bool:
    """必填字段全部具有非空有效值才算已配置；无必填字段时恒为已配置。"""

    config = config or {}
    required = [spec for spec in meta.config_schema if spec.required]
    if not required:
        return True
    return all(_has_value(config.get(spec.key)) for spec in required)


def public_config(meta: ProviderMeta, config: dict[str, Any]) -> dict[str, Any]:
    """返回可安全展示的配置：秘密字段只暴露是否已保存，绝不回显明文。"""

    config = config or {}
    secrets = secret_field_names(meta)
    result: dict[str, Any] = {
        "configured": is_configured(meta, config),
        "secret_saved": {key: bool(config.get(key)) for key in sorted(secrets)},
    }
    for spec in meta.config_schema:
        if spec.secret:
            continue
        value = config.get(spec.key, spec.default)
        result[spec.key] = value
    return result


def _validate_string(spec, value: Any, current: dict[str, Any]) -> Any:
    if not isinstance(value, str):
        raise Invalid(f"字段 {spec.key} 必须为字符串")
    if "\r" in value or "\n" in value:
        raise Invalid(f"字段 {spec.key} 不允许换行符")
    stripped = value.strip()
    if len(stripped) > spec.max_length:
        raise Invalid(f"字段 {spec.key} 超过长度上限 {spec.max_length}")
    if spec.secret and value == "":
        # 与通知渠道一致：空字符串表示“保留旧密文”，不是清空。
        return None
    return stripped


def _validate_url(spec, value: Any, _current: dict[str, Any]) -> Any:
    if not isinstance(value, str):
        raise Invalid(f"字段 {spec.key} 必须为字符串")
    if "\r" in value or "\n" in value:
        raise Invalid(f"字段 {spec.key} 不允许换行符")
    stripped = value.strip()
    if not stripped:
        return ""
    if len(stripped) > spec.max_length:
        raise Invalid(f"字段 {spec.key} 超过长度上限 {spec.max_length}")
    try:
        parts = urlsplit(stripped)
        if not parts.hostname or parts.username is not None or parts.password is not None or parts.query or parts.fragment:
            raise Invalid("网关地址不能包含账号、凭据、查询参数或片段")
        _ = parts.port
    except ValueError as exc:
        raise Invalid("网关地址无效") from exc
    if not stripped.startswith(("http://", "https://")):
        raise Invalid(f"字段 {spec.key} 必须是以 http:// 或 https:// 开头的地址")
    return stripped


def _validate_field(spec, value: Any, current: dict[str, Any]) -> Any:
    if spec.field_type not in _FIELD_TYPES:  # pragma: no cover - schema 自身错误
        raise Invalid(f"字段 {spec.key} 类型声明无效")
    if spec.field_type == "string":
        return _validate_string(spec, value, current)
    if spec.field_type == "url":
        return _validate_url(spec, value, current)
    if spec.field_type == "integer":
        if type(value) is not int:
            raise Invalid(f"字段 {spec.key} 必须为整数")
        return value
    if spec.field_type == "boolean":
        if type(value) is not bool:
            raise Invalid(f"字段 {spec.key} 必须为布尔值")
        return value
    # select
    if not isinstance(value, str) or value not in spec.options:
        raise Invalid(f"字段 {spec.key} 必须为可选项之一")
    return value


def merge_config(meta: ProviderMeta, old: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """按 schema 校验并合并配置补丁；未知字段一律拒绝。"""

    if not isinstance(patch, dict):
        raise Invalid("配置更新必须为对象")
    declared = {spec.key: spec for spec in meta.config_schema}
    if set(patch) - set(declared) - {"clear"}:
        raise Invalid("配置包含未声明的字段")
    if "clear" in patch:
        if patch != {"clear": True}:
            raise Invalid("清除配置不能同时填写新值")
        return {}
    result = dict(old or {})
    for key, value in patch.items():
        merged = _validate_field(declared[key], value, result)
        if merged is None:
            # secret 字段传入空字符串：保留旧值。
            continue
        result[key] = merged
    return result


def redact_message(text: str, secrets: Iterable[str]) -> str:
    """把错误消息中出现的敏感凭据替换为 ***，防止明文进入日志与审计。"""

    result = str(text)
    candidates = {item for item in secrets if isinstance(item, str) and len(item) >= 4}
    for secret in sorted(candidates, key=len, reverse=True):
        result = result.replace(secret, "***")
    return result