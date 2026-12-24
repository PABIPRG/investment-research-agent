# -*- coding: utf-8 -*-
"""策略插件包：Manifest v1.0、内置 6+1 包、Tier 1 安全 DSL、安装管线与注册表。

统一导出核心类型、异常、校验器、Runner 与注册表，供 A2/A3 集成层消费。
"""

from .builtins import (
    BUILTIN_MANIFESTS,
    LEGACY_KIND_TO_PACKAGE_ID,
    PACKAGE_ID_TO_LEGACY_KIND,
    get_builtin_manifest,
)
from .contracts import (
    TIER1_DECLARATIVE,
    TIER2_PYTHON_SANDBOX,
    TIER3_EXTERNAL,
    TIER_LABELS,
    TRUST_LABELS,
    UNSUPPORTED_TIER_CODE,
    VALID_STATUSES,
    VALID_TRUST_LEVELS,
    VALID_TIERS,
    DslAuditError,
    ManifestInvalidError,
    PackageIntegrityError,
    ParamsInvalidError,
    PluginConflictError,
    PluginInUseError,
    PluginRef,
    RunnerOutput,
    StrategyPluginError,
    StrategyRunner,
    StrategySliceContext,
    UnsupportedTierError,
)
from .dsl import (
    AuditedProgram,
    BuiltinLegacyRunner,
    DeclarativeIRRunner,
    RunnerRegistry,
    Tier1DslAuditor,
)
from .installer import (
    MAX_ZIP_ENTRIES,
    MAX_ZIP_UNCOMPRESSED_BYTES,
    ParsedPackage,
    TierAuditPipeline,
    build_install_preview,
    parse_hhstrat_zip,
)
from .manifest import (
    MANIFEST_FILENAME,
    MANIFEST_VERSION,
    compute_manifest_checksum,
    validate_manifest,
    validate_params,
)
from .registry import StrategyPluginRegistry

__all__ = [
    'BUILTIN_MANIFESTS',
    'LEGACY_KIND_TO_PACKAGE_ID',
    'PACKAGE_ID_TO_LEGACY_KIND',
    'get_builtin_manifest',
    'TIER1_DECLARATIVE',
    'TIER2_PYTHON_SANDBOX',
    'TIER3_EXTERNAL',
    'TIER_LABELS',
    'TRUST_LABELS',
    'UNSUPPORTED_TIER_CODE',
    'VALID_STATUSES',
    'VALID_TRUST_LEVELS',
    'VALID_TIERS',
    'DslAuditError',
    'ManifestInvalidError',
    'PackageIntegrityError',
    'ParamsInvalidError',
    'PluginConflictError',
    'PluginInUseError',
    'PluginRef',
    'RunnerOutput',
    'StrategyPluginError',
    'StrategyRunner',
    'StrategySliceContext',
    'UnsupportedTierError',
    'AuditedProgram',
    'BuiltinLegacyRunner',
    'DeclarativeIRRunner',
    'RunnerRegistry',
    'Tier1DslAuditor',
    'MAX_ZIP_ENTRIES',
    'MAX_ZIP_UNCOMPRESSED_BYTES',
    'ParsedPackage',
    'TierAuditPipeline',
    'build_install_preview',
    'parse_hhstrat_zip',
    'MANIFEST_FILENAME',
    'MANIFEST_VERSION',
    'compute_manifest_checksum',
    'validate_manifest',
    'validate_params',
    'StrategyPluginRegistry',
]