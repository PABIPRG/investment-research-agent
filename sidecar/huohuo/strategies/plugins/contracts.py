# -*- coding: utf-8 -*-
"""策略插件核心契约：层级、信任级别、异常体系、PluginRef 与 Runner 接口。

本包零公网依赖。安全底线：严禁 eval/exec/importlib 动态执行外部代码；
Tier 1 表达式只能经 dsl.py 的递归下降解析器 + 白名单算子 AST 解释执行。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

TIER1_DECLARATIVE = 'tier1_declarative'
TIER2_PYTHON_SANDBOX = 'tier2_python_sandbox'
TIER3_EXTERNAL = 'tier3_external'
VALID_TIERS = (TIER1_DECLARATIVE, TIER2_PYTHON_SANDBOX, TIER3_EXTERNAL)

VALID_TRUST_LEVELS = ('builtin', 'local_manual', 'community_verified', 'enterprise_signed')
VALID_STATUSES = ('installed', 'disabled', 'quarantined', 'uninstalled')

UNSUPPORTED_TIER_CODE = 'UNSUPPORTED_TIER_IN_CURRENT_VERSION'

TIER_LABELS = {
    TIER1_DECLARATIVE: 'Tier 1 声明式（安全 DSL）',
    TIER2_PYTHON_SANDBOX: 'Tier 2 Python 沙箱',
    TIER3_EXTERNAL: 'Tier 3 外部引擎',
}
TRUST_LABELS = {
    'builtin': '官方内置',
    'local_manual': '本地手动安装',
    'community_verified': '社区已验证',
    'enterprise_signed': '企业签名',
}


class StrategyPluginError(Exception):
    """策略插件统一异常基类：结构化错误码 + 消息。"""

    code = 'STRATEGY_PLUGIN_ERROR'

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message

    def to_dict(self) -> dict:
        return {'code': self.code, 'message': self.message}


class ManifestInvalidError(StrategyPluginError):
    code = 'MANIFEST_INVALID'


class ParamsInvalidError(StrategyPluginError):
    code = 'PARAMS_INVALID'


class UnsupportedTierError(StrategyPluginError):
    code = UNSUPPORTED_TIER_CODE


class DslAuditError(StrategyPluginError):
    """DSL 静态审计或解释执行失败；未来函数违规用 LOOKAHEAD_FORBIDDEN，循环依赖用 INDICATOR_CYCLE。"""

    code = 'DSL_AUDIT_FAILED'

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        if code is not None:
            self.code = code


class PackageIntegrityError(StrategyPluginError):
    code = 'PACKAGE_INTEGRITY_ERROR'


class PluginInUseError(StrategyPluginError):
    """策略包仍被策略或历史回测引用；为 A2/A3 引用保护流程预留。"""

    code = 'PLUGIN_IN_USE'


class PluginConflictError(StrategyPluginError):
    """同 (principal, package_id, version) 已存在，或 builtin 命名空间受保护。"""

    code = 'PLUGIN_CONFLICT'


@dataclass(frozen=True)
class PluginRef:
    """跨 Tier 统一的版本锚定：策略定义按此冻结插件版本。"""

    package_id: str
    version: str
    tier: str
    checksum_sha256: str

    def to_dict(self) -> dict:
        return {
            'package_id': self.package_id,
            'version': self.version,
            'tier': self.tier,
            'checksum_sha256': self.checksum_sha256,
        }


@dataclass(frozen=True, eq=False)
class StrategySliceContext:
    """物理时间切片上下文：策略代码只能访问 bars[:as_of_index + 1]。

    bars 可为 bar 字典列表或 DataFrame；返回副本，绝不暴露游标之后的行情。
    """

    symbol: str
    as_of_index: int
    bars: Any
    params: dict

    def bars_up_to_cursor(self) -> Any:
        bars = self.bars
        if bars is None:
            return []
        if hasattr(bars, 'iloc'):
            return bars.iloc[: self.as_of_index + 1].copy()
        return list(bars[: self.as_of_index + 1])


@dataclass(frozen=True, eq=False)
class RunnerOutput:
    """Runner 统一输出：signals 为与 df 等长且 index 对齐的 pandas.Series。"""

    signals: Any
    target_weights: Any = None
    diagnostics: dict = field(default_factory=dict)


class StrategyRunner(Protocol):
    def run(self, df: Any, params: dict, manifest: dict) -> RunnerOutput: ...