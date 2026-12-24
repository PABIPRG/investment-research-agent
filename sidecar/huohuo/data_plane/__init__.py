# -*- coding: utf-8 -*-
"""统一数据平面底层：Schema 驱动配置、限流熔断、注册表、网关、日线缓存、
隔离执行器、标准适配器与 Fail-Closed 交易日历。"""

from .assembly import build_builtin_providers, create_data_plane
from .bar_cache import DailyBarCache
from .calendar import FailClosedTradingCalendar
from .config import (
    is_configured,
    merge_config,
    public_config,
    redact_message,
    secret_field_names,
    validate_provider_kind,
)
from .contracts import (
    ADJUSTMENTS,
    ASSET_CLASSES,
    CAPABILITIES,
    PROVIDER_KINDS,
    SUPPORTED_PROVIDER_KINDS,
    TIERS,
    TIER_LABELS,
    UNSUPPORTED_PROVIDER_KIND_CODE,
    ConfigFieldSpec,
    ContractMismatchError,
    DataPlaneError,
    DataProvider,
    DataRequest,
    DataResponse,
    ProviderMeta,
    ProviderUnavailableError,
    UnsupportedProviderKindError,
)
from .gateway import DataGateway
from .isolation import run_isolated_module
from .providers import (
    AkShareProvider,
    BaoStockProvider,
    CninfoProvider,
    SinaTencentProvider,
    TushareProProvider,
)
from .rate_limit import CircuitBreaker, TokenBucketLimiter
from .registry import BUILTIN_PROVIDER_SPECS, DataProviderRegistry

__all__ = [
    "ADJUSTMENTS",
    "ASSET_CLASSES",
    "BUILTIN_PROVIDER_SPECS",
    "CAPABILITIES",
    "PROVIDER_KINDS",
    "SUPPORTED_PROVIDER_KINDS",
    "TIERS",
    "TIER_LABELS",
    "UNSUPPORTED_PROVIDER_KIND_CODE",
    "AkShareProvider",
    "BaoStockProvider",
    "CircuitBreaker",
    "CninfoProvider",
    "ConfigFieldSpec",
    "ContractMismatchError",
    "DailyBarCache",
    "DataGateway",
    "DataProvider",
    "DataProviderRegistry",
    "DataPlaneError",
    "DataRequest",
    "DataResponse",
    "FailClosedTradingCalendar",
    "ProviderMeta",
    "ProviderUnavailableError",
    "SinaTencentProvider",
    "TokenBucketLimiter",
    "TushareProProvider",
    "UnsupportedProviderKindError",
    "build_builtin_providers",
    "create_data_plane",
    "is_configured",
    "merge_config",
    "public_config",
    "redact_message",
    "run_isolated_module",
    "secret_field_names",
    "validate_provider_kind",
]