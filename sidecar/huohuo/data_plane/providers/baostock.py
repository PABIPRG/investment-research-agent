# -*- coding: utf-8 -*-
"""BaoStock 适配器（L1）：日线与指数日线，复用既有隔离子进程只读查询通道。

复权映射：不复权 → adjustflag "3"，前复权 → "2"；指数日线只支持不复权。
``baostock_daily.fetch_daily`` 要求 lookback 在 20..250，内部自动收紧，
返回后再按精确 [start_date, end_date] 窗口裁剪。
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Callable

from ..contracts import ContractMismatchError, DataRequest, DataResponse, ProviderUnavailableError
from ...market.baostock_daily import fetch_daily as _default_fetch_daily
from .common import builtin_meta, estimate_lookback_bars, normalize_ohlcv_records

_ADJUSTMENT_FLAGS = {"none": "3", "qfq": "2"}


class BaoStockProvider:
    """BaoStock：daily_ohlcv（A 股）与 index_daily（指数）。"""

    def __init__(
        self,
        *,
        fetcher: Callable[..., Any] | None = None,
        health_probe: Callable[[], Any] | None = None,
    ) -> None:
        self.meta = builtin_meta("baostock")
        self._fetcher = fetcher or _default_fetch_daily
        self._health_probe = health_probe

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        provider_id = self.meta.provider_id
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
        if self._health_probe is None:
            return {"status": "unknown", "provider_id": self.meta.provider_id}
        try:
            self._health_probe()
        except Exception:
            return {"status": "unhealthy", "provider_id": self.meta.provider_id}
        return {"status": "healthy", "provider_id": self.meta.provider_id}