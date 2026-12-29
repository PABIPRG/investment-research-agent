# -*- coding: utf-8 -*-
"""BaoStock 适配器（L1）：A 股日线、分钟线与指数日线。

复权映射：不复权 → adjustflag "3"，前复权 → "2"；指数日线只支持不复权。
近期查询仍限制为 250 根。受管回测根据明确的起止日请求完整窗口。
"""

from __future__ import annotations

from datetime import date, datetime, timezone
import time
from typing import Any, Callable

from ..contracts import ContractMismatchError, DataRequest, DataResponse, ProviderUnavailableError
from ...market.baostock_daily import fetch_daily as _default_fetch_daily
from ...market.history_window import MAX_DAILY_ROWS
from .common import builtin_meta, estimate_lookback_bars, normalize_ohlcv_records

_ADJUSTMENT_FLAGS = {"none": "3", "qfq": "2"}


class BaoStockProvider:
    """BaoStock：A 股日线、前复权分钟线和指数日线。"""

    def __init__(
        self,
        *,
        fetcher: Callable[..., Any] | None = None,
        health_probe: Callable[[], Any] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.meta = builtin_meta("baostock")
        self._fetcher = fetcher or _default_fetch_daily
        self._health_probe = health_probe
        self._clock = clock or time.monotonic

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.capability == "intraday_ohlcv":
            from .strategy import minutes
            return minutes(self,request)
        if request.capability == "daily_ohlcv":
            if request.asset_class != "a_share":
                raise ContractMismatchError(
                    "BaoStock 日线仅提供 A 股；指数请使用 index_daily", provider_id=provider_id
                )
            if request.adjustment not in _ADJUSTMENT_FLAGS:
                raise ContractMismatchError(
                    f"BaoStock 不支持复权口径 {request.adjustment}", provider_id=provider_id
                )
            indices = False
        elif request.capability == "index_daily":
            if request.asset_class != "index":
                raise ContractMismatchError(
                    "BaoStock index_daily 要求资产类别为 index", provider_id=provider_id
                )
            if request.adjustment != "none":
                raise ContractMismatchError(
                    "BaoStock 指数日线不支持复权", provider_id=provider_id
                )
            indices = True
        else:
            raise ContractMismatchError(
                f"BaoStock 不支持能力 {request.capability}", provider_id=provider_id
            )
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError("BaoStock 需要明确的证券代码", provider_id=provider_id)
        lookback = max(20, min(250, estimate_lookback_bars(request.start_date, request.end_date)))
        adjustment = _ADJUSTMENT_FLAGS.get(request.adjustment, "3")
        try:
            from ..transport import active, guarded_worker
            if active() and self._fetcher is _default_fetch_daily:
                if request.strict_window and request.start_date and request.end_date:
                    days = (date.fromisoformat(request.end_date) - date.fromisoformat(request.start_date)).days + 1
                    lookback = max(20, min(MAX_DAILY_ROWS, days))
                rows = guarded_worker("baostock",{"code":symbol,"lookback":lookback,"indices":indices,
                    "adjustment":adjustment,"start_date":request.start_date,"end_date":request.end_date},
                    timeout=8,limit=1_000_000 if lookback > 250 else 200_000)
            else:
                rows = self._fetcher(symbol, lookback, indices=indices, adjustment=adjustment)
        except Exception as exc:
            raise ProviderUnavailableError(
                f"BaoStock 获取失败: {exc}", provider_id=provider_id
            ) from exc
        if not isinstance(rows, list):
            raise ProviderUnavailableError("BaoStock 响应不是记录列表", provider_id=provider_id)
        records = normalize_ohlcv_records(
            rows, start_date=request.start_date, end_date=request.end_date
        )
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            source_endpoint="baostock:daily" if not indices else "baostock:index",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={
                "indices": indices,
                "adjust_flag": adjustment,
                "lookback": lookback,
                "transport": "isolated_subprocess",
            },
        )

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        """手动连接探针：通过隔离子进程只读查询上证指数近 20 日线验证通道可用性。"""

        started = self._clock()
        try:
            if self._health_probe is not None:
                self._health_probe()
                rows: Any = [True]
            else:
                rows = self._fetcher("000001", 20, indices=True, adjustment="3")
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
                "error_code": getattr(exc, "code", None) or "BAOSTOCK_HEALTH_FAILED",
                "message": str(exc) or type(exc).__name__,
            }
        latency_ms = round(max(0.0, (self._clock() - started) * 1000), 2)
        if not isinstance(rows, list) or not rows:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": latency_ms,
                "error_code": "BAOSTOCK_EMPTY_RESPONSE",
                "message": "BaoStock 探针返回空结果",
            }
        return {
            "status": "healthy",
            "provider_id": self.meta.provider_id,
            "latency_ms": latency_ms,
            "message": "BaoStock 公开接口连接正常",
        }
