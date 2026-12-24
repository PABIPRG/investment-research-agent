# -*- coding: utf-8 -*-
"""巨潮资讯适配器（L0）：公告与公司资料，经隔离 akshare_worker 子进程执行。

官方原始披露渠道；只暴露只读接口，任何异常都转为结构化错误，绝不外泄原文。
"""

from __future__ import annotations

from datetime import datetime, timezone
import time
from typing import Any, Callable

from ..contracts import ContractMismatchError, DataRequest, DataResponse, ProviderUnavailableError
from ..isolation import run_isolated_module
from ..disclosures import cninfo_kwargs
from .common import builtin_meta

WORKER_MODULE = "huohuo.data_plane.akshare_worker"

_FUNCTIONS = {
    "announcements": "stock_zh_a_disclosure_report_cninfo",
    "company_profile": "stock_profile_cninfo",
}


def _default_caller(payload: dict[str, Any]) -> dict[str, Any]:
    from ..transport import active, guarded_worker
    if active():
        return guarded_worker("akshare",payload)
    return run_isolated_module(WORKER_MODULE, payload)


class CninfoProvider:
    """巨潮资讯的沪深京、港股公告及沪深公司资料。"""

    def __init__(
        self,
        *,
        caller: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.meta = builtin_meta("cninfo")
        self._caller = caller or _default_caller
        self._clock = clock or time.monotonic

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.capability == "issuer_directory":
            from .issuer_directory import fetch
            return fetch(self.meta, request)
        if request.capability not in _FUNCTIONS:
            raise ContractMismatchError(
                f"巨潮资讯不支持能力 {request.capability}", provider_id=provider_id
            )
        if (request.asset_class != ("hk_stock" if request.market == "HKEX" else "a_share")
                or request.market != "CN" and request.capability != "announcements"):
            raise ContractMismatchError("巨潮资讯不提供该市场的这类资料", provider_id=provider_id)
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError("巨潮资讯需要明确的证券代码", provider_id=provider_id)
        function = _FUNCTIONS[request.capability]
        kwargs = cninfo_kwargs(request, symbol) if request.capability == "announcements" else {"symbol": symbol}
        payload = {"function": function, "kwargs": kwargs}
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
            currency="unknown" if request.market == "HKEX" else "CNY",
            timezone="Asia/Hong_Kong" if request.market == "HKEX" else "Asia/Shanghai",
            source_endpoint=f"akshare:{function}",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"function": function, "transport": "isolated_subprocess"},
        )

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        """手动连接探针：通过隔离子进程只读查询单只 A 股公司资料验证巨潮披露通道。"""

        started = self._clock()
        try:
            result = self._caller({"function": "stock_profile_cninfo", "kwargs": {"symbol": "600519"}})
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
                "error_code": getattr(exc, "code", None) or "CNINFO_HEALTH_FAILED",
                "message": str(exc) or type(exc).__name__,
            }
        latency_ms = round(max(0.0, (self._clock() - started) * 1000), 2)
        records = result.get("records") if isinstance(result, dict) else None
        if not isinstance(records, list) or not records:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": latency_ms,
                "error_code": "CNINFO_EMPTY_RESPONSE",
                "message": "巨潮资讯探针返回空结果",
            }
        return {
            "status": "healthy",
            "provider_id": self.meta.provider_id,
            "latency_ms": latency_ms,
            "message": "巨潮资讯披露接口连接正常",
        }
