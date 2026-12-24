# -*- coding: utf-8 -*-
"""数据平面核心契约：分层、能力、异常与请求/响应结构。

本包零网络、零第三方依赖；所有对外错误必须携带结构化错误码，
不得把底层网络或存储异常原文直接抛给调用方。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Protocol, runtime_checkable

from ..research_entities.errors import SourceUnavailable

TIERS = ("L0", "L1", "L2", "L3")
TIER_LABELS = {
    "L0": "官方原始",
    "L1": "公开免费",
    "L2": "用户自带凭证 (BYOK)",
    "L3": "企业/机构授权",
}

PROVIDER_KINDS = ("builtin", "http_custom", "mcp")
SUPPORTED_PROVIDER_KINDS = ("builtin", "http_custom")
UNSUPPORTED_PROVIDER_KIND_CODE = "UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION"

CAPABILITIES = (
    "daily_ohlcv",
    "intraday_ohlcv",
    "sector_membership",
    "quote_snapshot",
    "financial_summary",
    "announcements",
    "company_profile",
    "trading_calendar",
    "index_daily",
    "news",
    "market_scan",
    "security_directory",
    "issuer_directory",
    "company_universe",
    "research_table",
    "hk_quote",
)
ADJUSTMENTS = ("none", "qfq", "hfq")
ASSET_CLASSES = ("a_share", "etf", "index")


class DataPlaneError(Exception):
    """数据平面统一异常基类：错误码 + 消息 + 结构化细节。"""

    def __init__(
        self,
        code: str,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.details: dict[str, Any] = dict(details or {})

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "details": dict(self.details)}


class UnsupportedProviderKindError(DataPlaneError):
    """多态扩展槽已预留，但当前版本只允许执行 builtin。"""

    def __init__(
        self,
        provider_kind: str,
        message: str | None = None,
        details: dict[str, Any] | None = None,
    ) -> None:
        self.provider_kind = provider_kind
        merged = {"provider_kind": provider_kind, **(details or {})}
        super().__init__(
            UNSUPPORTED_PROVIDER_KIND_CODE,
            message or f"当前版本暂不支持 {provider_kind} 类型数据源",
            merged,
        )


class ProviderUnavailableError(SourceUnavailable):
    """所有候选数据源都不可用时抛出；携带逐源脱敏原因。"""

    def __init__(
        self,
        message: str,
        *,
        code: str = "PROVIDER_UNAVAILABLE",
        provider_id: str | None = None,
        retryable: bool = True,
        attempted_providers: list[str] | tuple[str, ...] = (),
        failure_reasons: dict[str, str] | None = None,
        quality: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.provider_id = provider_id
        self.retryable = retryable
        self.attempted_providers: list[str] = list(attempted_providers)
        self.failure_reasons: dict[str, str] = dict(failure_reasons or {})
        self.quality = quality


class ContractMismatchError(ProviderUnavailableError):
    """响应口径与请求不一致；绝不混用不同口径数据，且不应重试同一源。"""

    def __init__(
        self,
        message: str,
        *,
        provider_id: str | None = None,
        attempted_providers: list[str] | tuple[str, ...] = (),
        failure_reasons: dict[str, str] | None = None,
    ) -> None:
        super().__init__(
            message,
            code="CONTRACT_MISMATCH",
            provider_id=provider_id,
            retryable=False,
            attempted_providers=attempted_providers,
            failure_reasons=failure_reasons,
        )


@dataclass
class ConfigFieldSpec:
    """Schema 驱动配置表单的单个字段声明。"""

    key: str
    label: str
    field_type: str = "string"  # string|url|integer|boolean|select
    required: bool = False
    secret: bool = False
    placeholder: str = ""
    description: str = ""
    default: Any = None
    options: tuple[str, ...] = ()
    max_length: int = 500

    def to_dict(self) -> dict[str, Any]:
        return {
            "key": self.key,
            "label": self.label,
            "field_type": self.field_type,
            "required": self.required,
            "secret": self.secret,
            "placeholder": self.placeholder,
            "description": self.description,
            "default": self.default,
            "options": list(self.options),
            "max_length": self.max_length,
        }


@dataclass
class ProviderMeta:
    """数据源元数据：能力、口径、限流与配置 schema 的唯一声明处。"""

    provider_id: str
    display_name: str
    tier: str
    provider_kind: str = "builtin"
    capabilities: tuple[str, ...] = ()
    asset_classes: tuple[str, ...] = ("a_share",)
    adjustments: tuple[str, ...] = ("none", "qfq")
    default_enabled: bool = True
    default_priority: int = 100
    rate_limit_domain: str = ""
    rate_limit_per_sec: float = 2.0
    rate_limit_burst: int = 4
    supports_volume_verified: bool = False
    requires_config: bool = False
    endpoint_url: str | None = None
    description: str = ""
    docs_url: str = ""
    config_schema: tuple[ConfigFieldSpec, ...] = ()

    def secret_fields(self) -> frozenset[str]:
        return frozenset(spec.key for spec in self.config_schema if spec.secret)

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider_id": self.provider_id,
            "display_name": self.display_name,
            "tier": self.tier,
            "tier_label": TIER_LABELS.get(self.tier, self.tier),
            "provider_kind": self.provider_kind,
            "capabilities": list(self.capabilities),
            "asset_classes": list(self.asset_classes),
            "adjustments": list(self.adjustments),
            "default_enabled": self.default_enabled,
            "default_priority": self.default_priority,
            "rate_limit_domain": self.rate_limit_domain,
            "rate_limit_per_sec": self.rate_limit_per_sec,
            "rate_limit_burst": self.rate_limit_burst,
            "supports_volume_verified": self.supports_volume_verified,
            "requires_config": self.requires_config,
            "endpoint_url": self.endpoint_url,
            "description": self.description,
            "docs_url": self.docs_url,
            "config_schema": [spec.to_dict() for spec in self.config_schema],
        }


@dataclass
class DataRequest:
    """一次数据请求；口径（复权、资产类别、量核验）必须显式声明。"""

    capability: str
    symbol: str | None = None
    asset_class: str = "a_share"
    start_date: str | None = None
    end_date: str | None = None
    adjustment: str = "none"
    requires_volume_verified: bool = False
    principal: str = "local"
    params: dict[str, Any] = field(default_factory=dict)
    # Program-owned. Never unpack tool arguments into these fields.
    profile: str = "personal"
    market: str = "CN"
    actions: tuple[str, ...] = ("query", "local")
    connection_ids: tuple[str, ...] = ()
    allowed_upstreams: tuple[str, ...] = ()
    fallback_on: tuple[str, ...] = ("unavailable", "rate_limited", "incomplete", "invalid", "empty")
    expected_sessions: tuple[str, ...] | None = None
    required_fields: tuple[str, ...] = ()
    strict_window: bool = False
    upstream: str = ""
    recipient: str = ""
    as_of: str = ""
    strict_observation: bool = False
    # Supplied by the gateway for each individual transport, including pagination.
    before_request: Callable[[], None] | None = field(default=None, repr=False, compare=False)
    requested_at: float | None = field(default=None, repr=False, compare=False)


@dataclass
class DataResponse:
    """单个数据源的响应；口径与量单位证据随数据一起返回。"""

    provider_id: str
    tier: str
    capability: str
    records: list[dict[str, Any]]
    symbol: str | None = None
    asset_class: str = "a_share"
    adjustment: str = "none"
    currency: str = "CNY"
    timezone: str = "Asia/Shanghai"
    volume_verified: bool = False
    volume_unit: str = "unknown"
    volume_unit_evidence: str | None = None
    source_endpoint: str = ""
    observed_at: str = ""
    cache_hit: bool = False
    warnings: list[str] = field(default_factory=list)
    raw_meta: dict[str, Any] = field(default_factory=dict)
    provenance: dict[str, Any] = field(default_factory=dict)
    coverage: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider_id": self.provider_id,
            "tier": self.tier,
            "capability": self.capability,
            "records": list(self.records),
            "symbol": self.symbol,
            "asset_class": self.asset_class,
            "adjustment": self.adjustment,
            "currency": self.currency,
            "timezone": self.timezone,
            "volume_verified": self.volume_verified,
            "volume_unit": self.volume_unit,
            "volume_unit_evidence": self.volume_unit_evidence,
            "source_endpoint": self.source_endpoint,
            "observed_at": self.observed_at,
            "cache_hit": self.cache_hit,
            "warnings": list(self.warnings),
            "raw_meta": dict(self.raw_meta),
            **({"provenance": dict(self.provenance)} if self.provenance else {}),
            **({"coverage": dict(self.coverage)} if self.coverage else {}),
        }


@runtime_checkable
class DataProvider(Protocol):
    """数据源适配器协议：元数据 + 抓取 + 健康检查。"""

    meta: ProviderMeta

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse: ...

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]: ...
