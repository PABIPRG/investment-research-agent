# -*- coding: utf-8 -*-
"""巨潮资讯适配器（L0）：公告与公司资料，经隔离 akshare_worker 子进程执行。

官方原始披露渠道；只暴露只读接口，任何异常都转为结构化错误，绝不外泄原文。
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

from ..contracts import ContractMismatchError, DataRequest, DataResponse, ProviderUnavailableError
from ..isolation import run_isolated_module
from .common import builtin_meta

WORKER_MODULE = "huohuo.data_plane.akshare_worker"

_FUNCTIONS = {
    "announcements": "stock_zh_a_disclosure_report_cninfo",
    "company_profile": "stock_profile_cninfo",
}


def _default_caller(payload: dict[str, Any]) -> dict[str, Any]:
    return run_isolated_module(WORKER_MODULE, payload)


class CninfoProvider:
    """巨潮资讯：announcements 与 company_profile，仅 A 股。"""

    def __init__(self, *, caller: Callable[[dict[str, Any]], dict[str, Any]] | None = None) -> None:
        self.meta = builtin_meta("cninfo")
        self._caller = caller or _default_caller

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.capability not in _FUNCTIONS:
            raise ContractMismatchError(
                f"巨潮资讯不支持能力 {request.capability}", provider_id=provider_id
            )
        if request.asset_class != "a_share":
            raise ContractMismatchError("巨潮资讯仅提供 A 股披露数据", provider_id=provider_id)
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError("巨潮资讯需要明确的 A 股代码", provider_id=provider_id)
        function = _FUNCTIONS[request.capability]
        payload = {"function": function, "kwargs": {"symbol": symbol}}
        try:
            result = self._caller(payload)
        except ContractMismatchError:
            raise
        except Exception as exc:
            raise ProviderUnavailableError(
                f"巨潮资讯获取失败: {exc}", provider_id=provider_id
            ) from exc
        records = result.get("records") if isinstance(result, dict) else None
        if not isinstance(records, list):
            raise ProviderUnavailableError(
                "巨潮资讯响应缺少 records 列表", provider_id=provider_id
            )
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint=f"akshare:{function}",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"function": function, "transport": "isolated_subprocess"},
        )

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        # 健康状态由网关真实抓取路径与熔断器维护；不主动发起探测请求。
        return {"status": "unknown", "provider_id": self.meta.provider_id}