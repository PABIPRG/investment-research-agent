# -*- coding: utf-8 -*-
"""新浪/腾讯公开行情适配器（L1）：快照、不复权日线与交易日历。

只支持沪深京股票及港股不复权日线；前/后复权与 ETF/指数日线一律口径拒绝（ContractMismatch），
绝不把其他口径数据混入。交易日历走既有 Fail-Closed TradingCalendar。
"""

from __future__ import annotations

from datetime import datetime, timezone
import time
from typing import Any, Callable

from ..contracts import ContractMismatchError, DataRequest, DataResponse, ProviderUnavailableError
from ...market.calendar import CalendarUnavailable, TradingCalendar
from ...market.quotes import sina as _default_quote_reader
from ...market.technical import sina as _default_kline_reader
from .common import builtin_meta, estimate_lookback_bars, normalize_ohlcv_records


class SinaTencentProvider:
    """新浪/腾讯：quote_snapshot、daily_ohlcv（不复权）与 trading_calendar。"""

    def __init__(
        self,
        *,
        quote_reader: Callable[..., Any] | None = None,
        kline_reader: Callable[..., Any] | None = None,
        calendar_factory: Callable[[], Any] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.meta = builtin_meta("sina_tencent")
        self._quote_reader = quote_reader or _default_quote_reader
        self._kline_reader = kline_reader or _default_kline_reader
        self._calendar_factory = calendar_factory or TradingCalendar
        self._clock = clock or time.monotonic

    # ── 快照 ────────────────────────────────────────────────────────

    def _snapshot(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.asset_class not in ("a_share", "etf", "index"):
            raise ContractMismatchError(
                f"新浪/腾讯快照不支持资产类别 {request.asset_class}", provider_id=provider_id
            )
        codes: list[str] = []
        params = request.params if isinstance(request.params, dict) else {}
        raw_codes = params.get("codes")
        if isinstance(raw_codes, list):
            codes = [item.strip() for item in raw_codes if isinstance(item, str) and item.strip()]
        if not codes and isinstance(request.symbol, str) and request.symbol.strip():
            codes = [request.symbol.strip()]
        if not codes:
            raise ContractMismatchError("快照请求需要 symbol 或 codes", provider_id=provider_id)
        try:
            rows = self._quote_reader(codes, indices=request.asset_class == "index")
        except Exception as exc:
            raise ProviderUnavailableError(
                f"新浪/腾讯快照获取失败: {exc}", provider_id=provider_id
            ) from exc
        if not isinstance(rows, list):
            raise ProviderUnavailableError("新浪/腾讯快照响应不是记录列表", provider_id=provider_id)
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=rows,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="sina:quotes",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"codes": codes, "indices": request.asset_class == "index"},
        )

    # ── 日线 ────────────────────────────────────────────────────────

    def _daily(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.asset_class != "a_share" or request.adjustment != "none":
            raise ContractMismatchError(
                "新浪/腾讯日线仅支持 A 股不复权", provider_id=provider_id
            )
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError("新浪/腾讯日线需要明确的 A 股代码", provider_id=provider_id)
        lookback = estimate_lookback_bars(request.start_date, request.end_date)
        try:
            rows = self._kline_reader(symbol, lookback)
        except Exception as exc:
            raise ProviderUnavailableError(
                f"新浪/腾讯日线获取失败: {exc}", provider_id=provider_id
            ) from exc
        if not isinstance(rows, list):
            raise ProviderUnavailableError("新浪/腾讯日线响应不是记录列表", provider_id=provider_id)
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
            adjustment="none",
            source_endpoint="sina:kline",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"lookback": lookback},
        )

    # ── 交易日历 ────────────────────────────────────────────────────

    def _calendar(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        try:
            from ..transport import active, guarded_worker
            if active() and self._calendar_factory is TradingCalendar:
                document = TradingCalendar(loader=lambda: guarded_worker("calendar",{},timeout=12)).refresh()
            else:
                document = self._calendar_factory().refresh()
        except CalendarUnavailable as exc:
            raise ProviderUnavailableError(
                f"交易日历不可用: {exc}", provider_id=provider_id, code="CALENDAR_UNAVAILABLE"
            ) from exc
        except Exception as exc:
            raise ProviderUnavailableError(
                f"交易日历获取失败: {exc}", provider_id=provider_id
            ) from exc
        days = document.get("trading_days") if isinstance(document, dict) else None
        if not isinstance(days, list) or not all(isinstance(item, str) for item in days):
            raise ProviderUnavailableError("交易日历响应缺少交易日列表", provider_id=provider_id)
        start = request.start_date
        end = request.end_date
        records = [
            {"trade_date": day}
            for day in days
            if (start is None or day >= start) and (end is None or day <= end)
        ]
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="sina:trading_calendar",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={
                "source": document.get("source"),
                "coverage_start": document.get("coverage_start"),
                "coverage_end": document.get("coverage_end"),
                "observed_at": document.get("observed_at"),
                "cache_stale": document.get("cache_stale"),
            },
        )

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.market in ("BSE", "HKEX"):
            from .listed_prices import fetch
            return fetch(self.meta, request)
        if request.upstream and (request.capability == "market_scan" or
                (request.capability == "news" and request.params.get("normalized"))):
            from .sections import section
            return section(self.meta,request)
        if request.capability == "quote_snapshot":
            return self._snapshot(request)
        if request.capability == "daily_ohlcv":
            return self._daily(request)
        if request.capability == "trading_calendar":
            return self._calendar(request)
        raise ContractMismatchError(
            f"新浪/腾讯不支持能力 {request.capability}",
            provider_id=self.meta.provider_id,
        )

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        """手动连接探针：用单只 A 股只读快照验证新浪/腾讯通道可用性。"""

        started = self._clock()
        try:
            rows = self._quote_reader(["600519"], indices=False)
        except Exception as exc:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
                "error_code": getattr(exc, "code", None) or "SINA_TENCENT_HEALTH_FAILED",
                "message": str(exc) or type(exc).__name__,
            }
        latency_ms = round(max(0.0, (self._clock() - started) * 1000), 2)
        if not isinstance(rows, list) or not rows:
            return {
                "status": "unhealthy",
                "provider_id": self.meta.provider_id,
                "latency_ms": latency_ms,
                "error_code": "SINA_TENCENT_EMPTY_RESPONSE",
                "message": "新浪/腾讯公开行情探针返回空结果",
            }
        return {
            "status": "healthy",
            "provider_id": self.meta.provider_id,
            "latency_ms": latency_ms,
            "message": "新浪/腾讯公开行情连接正常",
        }
