# -*- coding: utf-8 -*-
"""AKShare 聚合适配器（L1）：所有第三方库调用都经白名单隔离子进程执行。

A 股日线先试 ``stock_zh_a_daily``，失败回退 ``stock_zh_a_hist``；
ETF 日线仅支持不复权；指数、财务、公告、资料与新闻按能力分派。
任何失败都转为结构化错误，绝不把第三方异常原文直接抛给调用方。
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import time
from typing import Any, Callable

from ..contracts import (
    ContractMismatchError,
    DataRequest,
    DataResponse,
    ProviderUnavailableError,
)
from ..isolation import run_isolated_module
from ..disclosures import cninfo_kwargs
from .common import builtin_meta, normalize_ohlcv_records

WORKER_MODULE = "huohuo.data_plane.akshare_worker"

_ADJUST_MAP = {"none": "", "qfq": "qfq", "hfq": "hfq"}


def _default_caller(payload: dict[str, Any]) -> dict[str, Any]:
    from ..transport import active, guarded_worker
    if active():
        return guarded_worker("akshare",payload)
    return run_isolated_module(WORKER_MODULE, payload)


def _compact_date(value: str | None) -> str | None:
    """``YYYY-MM-DD`` → ``YYYYMMDD``（AKShare 日期参数格式）；其余原样返回。"""

    if isinstance(value, str) and len(value) == 10 and value[4:5] == "-":
        return value.replace("-", "")
    return value


def _exchange_prefixed(code: str) -> str:
    """600519 → sh600519；000001/159915 → sz 前缀。仅用于新浪系接口。"""

    return ("sh" if code.startswith(("5", "6", "9")) else "sz") + code


def _filter_spot_rows(records: list[Any], codes: list[str]) -> list[dict[str, Any]]:
    wanted = {str(item).strip() for item in codes}
    matched: list[dict[str, Any]] = []
    for row in records:
        if not isinstance(row, dict):
            continue
        code = row.get("代码") or row.get("code") or row.get("symbol")
        if code is not None and str(code).strip() in wanted:
            matched.append(row)
    return matched


class AkShareProvider:
    """AKShare 聚合：日线、快照、财务、公告、资料与全球新闻。"""

    def __init__(
        self,
        *,
        caller: Callable[[dict[str, Any]], dict[str, Any]] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self.meta = builtin_meta("akshare")
        self._caller = caller or _default_caller
        self._clock = clock or time.monotonic

    # ── 通道 ────────────────────────────────────────────────────────

    def _call(self, function: str, kwargs: dict[str, Any]) -> list[Any]:
        result = self._caller({"function": function, "kwargs": kwargs})
        records = result.get("records") if isinstance(result, dict) else None
        if not isinstance(records, list):
            raise ProviderUnavailableError(
                f"AKShare {function} 响应缺少 records 列表",
                provider_id=self.meta.provider_id,
            )
        return records

    def _require_a_share(self, request: DataRequest, capability_hint: str) -> str:
        if request.asset_class != "a_share":
            raise ContractMismatchError(
                f"{capability_hint} 仅支持 A 股", provider_id=self.meta.provider_id
            )
        symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
        if not symbol:
            raise ContractMismatchError(f"{capability_hint} 需要明确的 A 股代码", provider_id=self.meta.provider_id)
        return symbol

    # ── 日线 ────────────────────────────────────────────────────────

    def _daily_a_share(self, request: DataRequest, symbol: str) -> list[dict[str, Any]]:
        adjust = _ADJUST_MAP.get(request.adjustment)
        if adjust is None:
            raise ContractMismatchError(
                f"AKShare 不支持复权口径 {request.adjustment}",
                provider_id=self.meta.provider_id,
            )
        start = _compact_date(request.start_date)
        end = _compact_date(request.end_date)
        failures: dict[str, str] = {}
        # 先试新浪系日线；失败回退东财 hist（支持复权）。
        attempts = (
            ("stock_zh_a_daily", {"symbol": _exchange_prefixed(symbol), "adjust": adjust}),
            ("stock_zh_a_hist", {"symbol": symbol, "period": "daily", "adjust": adjust}),
        )
        for function, kwargs in attempts:
            upstream = "sina" if function == "stock_zh_a_daily" else "eastmoney"
            if request.upstream and request.upstream != upstream:
                continue
            if start is not None:
                kwargs["start_date"] = start
            if end is not None:
                kwargs["end_date"] = end
            try:
                return normalize_ohlcv_records(
                    self._call(function, kwargs),
                    start_date=request.start_date,
                    end_date=request.end_date,
                )
            except Exception as exc:
                failures[function] = str(exc) or type(exc).__name__
        raise ProviderUnavailableError(
            "AKShare A 股日线两个通道均失败",
            provider_id=self.meta.provider_id,
            failure_reasons=failures,
        )

    def _daily_etf(self, request: DataRequest, symbol: str) -> list[dict[str, Any]]:
        if request.adjustment != "none":
            raise ContractMismatchError(
                "AKShare ETF 日线仅支持不复权", provider_id=self.meta.provider_id
            )
        records = self._call("fund_etf_hist_sina", {"symbol": _exchange_prefixed(symbol)})
        return normalize_ohlcv_records(
            records, start_date=request.start_date, end_date=request.end_date
        )

    def _daily(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.capability == "daily_ohlcv":
            if request.asset_class == "a_share":
                symbol = self._require_a_share(request, "AKShare A 股日线")
                records = self._daily_a_share(request, symbol)
            elif request.asset_class == "etf":
                symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
                if not symbol:
                    raise ContractMismatchError(
                        "AKShare ETF 日线需要明确的基金代码", provider_id=provider_id
                    )
                records = self._daily_etf(request, symbol)
            else:
                raise ContractMismatchError(
                    "AKShare 指数日线请使用 index_daily", provider_id=provider_id
                )
        elif request.capability == "index_daily":
            if request.asset_class != "index":
                raise ContractMismatchError(
                    "AKShare index_daily 要求资产类别为 index", provider_id=provider_id
                )
            symbol = request.symbol.strip() if isinstance(request.symbol, str) else ""
            if not symbol:
                raise ContractMismatchError(
                    "AKShare 指数日线需要明确的指数代码", provider_id=provider_id
                )
            kwargs: dict[str, Any] = {"symbol": symbol, "period": "daily"}
            start = _compact_date(request.start_date)
            end = _compact_date(request.end_date)
            if start is not None:
                kwargs["start_date"] = start
            if end is not None:
                kwargs["end_date"] = end
            records = normalize_ohlcv_records(
                self._call("index_zh_a_hist", kwargs),
                start_date=request.start_date,
                end_date=request.end_date,
            )
        else:
            raise ContractMismatchError(
                f"AKShare 不支持能力 {request.capability}", provider_id=provider_id
            )
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            source_endpoint=("akshare:daily" if not request.upstream else "akshare:" + (
                "index_zh_a_hist" if request.asset_class == "index" else
                "fund_etf_hist_sina" if request.asset_class == "etf" else
                "stock_zh_a_daily" if request.upstream == "sina" else "stock_zh_a_hist")),
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"adjustment": request.adjustment},
        )

    # ── 快照 / 财务 / 公告 / 资料 / 新闻 ────────────────────────────

    def _quote_snapshot(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        if request.asset_class != "a_share":
            raise ContractMismatchError(
                "AKShare 实时快照（stock_zh_a_spot_em）仅覆盖 A 股", provider_id=provider_id
            )
        records = self._call("stock_zh_a_spot_em", {})
        params = request.params if isinstance(request.params, dict) else {}
        codes: list[str] = []
        raw_codes = params.get("codes")
        if isinstance(raw_codes, list):
            codes = [item.strip() for item in raw_codes if isinstance(item, str) and item.strip()]
        if not codes and isinstance(request.symbol, str) and request.symbol.strip():
            codes = [request.symbol.strip()]
        if codes:
            records = _filter_spot_rows(records, codes)
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint="akshare:stock_zh_a_spot_em",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"codes": codes},
        )

    def _simple_capability(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        functions = {
            "financial_summary": "stock_financial_abstract",
            "announcements": "stock_zh_a_disclosure_report_cninfo",
            "company_profile": "stock_profile_cninfo",
        }
        if request.capability not in functions:
            raise ContractMismatchError(
                f"AKShare 不支持能力 {request.capability}", provider_id=provider_id
            )
        symbol = self._require_a_share(request, f"AKShare {request.capability}")
        kwargs = cninfo_kwargs(request, symbol) if request.capability == "announcements" else {"symbol": symbol}
        records = self._call(functions[request.capability], kwargs)
        return DataResponse(
            provider_id=provider_id,
            tier=self.meta.tier,
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            source_endpoint=f"akshare:{functions[request.capability]}",
            observed_at=datetime.now(timezone.utc).isoformat(),
            raw_meta={"function": functions[request.capability]},
        )

    def _news(self, request: DataRequest) -> DataResponse:
        provider_id = self.meta.provider_id
        failures: dict[str, str] = {}
        for function in ("stock_info_global_em", "stock_info_global_cls"):
            upstream = "eastmoney" if function == "stock_info_global_em" else "cls"
            if request.upstream and request.upstream != upstream:
                continue
            try:
                records = self._call(function, {})
            except Exception as exc:
                failures[function] = str(exc) or type(exc).__name__
                continue
            return DataResponse(
                provider_id=provider_id,
                tier=self.meta.tier,
                capability=request.capability,
                records=records,
                symbol=request.symbol,
                asset_class=request.asset_class,
                source_endpoint=f"akshare:{function}",
                observed_at=datetime.now(timezone.utc).isoformat(),
                raw_meta={"function": function, "fallbacks": list(failures)},
            )
        raise ProviderUnavailableError(
            "AKShare 全球新闻两个通道均失败",
            provider_id=provider_id,
            failure_reasons=failures,
        )

    def fetch(self, request: DataRequest, config: dict[str, Any]) -> DataResponse:
        if request.capability == "intraday_ohlcv":
            from .strategy import minutes
            return minutes(self,request)
        if request.capability == "sector_membership":
            from .strategy import constituents
            return constituents(self,request)
        if request.capability == "financial_summary" and request.upstream == "eastmoney":
            from .statements import fetch
            return fetch(self.meta, request)
        if request.capability in ("research_table", "hk_quote"):
            from ..research_readers import read
            return read(self, request)
        if request.upstream and (request.capability == "market_scan" or
                (request.capability in ("news","quote_snapshot") and request.params.get("normalized"))):
            from .sections import section
            return section(self.meta,request)
        if request.capability in ("daily_ohlcv", "index_daily"):
            return self._daily(request)
        if request.capability == "quote_snapshot":
            return self._quote_snapshot(request)
        if request.capability == "news":
            return self._news(request)
        return self._simple_capability(request)

    def check_health(self, config: dict[str, Any]) -> dict[str, Any]:
        """手动连接探针：用近 14 日轻量只读日线查询验证 AKShare 隔离通道可用性。"""

        started = self._clock()
        today = datetime.now(timezone.utc).date()
        start = (today - timedelta(days=14)).strftime("%Y%m%d")
        end = today.strftime("%Y%m%d")
        attempts = (
            ("stock_zh_a_daily", {"symbol": "sh600519", "adjust": "", "start_date": start, "end_date": end}),
            ("stock_zh_a_hist", {"symbol": "600519", "period": "daily", "adjust": "", "start_date": start, "end_date": end}),
        )
        errors: list[str] = []
        for function, kwargs in attempts:
            try:
                records = self._call(function, kwargs)
            except Exception as exc:
                errors.append(f"{function}: {str(exc) or type(exc).__name__}")
                continue
            if records:
                return {
                    "status": "healthy",
                    "provider_id": self.meta.provider_id,
                    "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
                    "message": "AKShare 聚合接口连接正常",
                }
            errors.append(f"{function}: 返回空结果")
        return {
            "status": "unhealthy",
            "provider_id": self.meta.provider_id,
            "latency_ms": round(max(0.0, (self._clock() - started) * 1000), 2),
            "error_code": "AKSHARE_HEALTH_FAILED",
            "message": "；".join(errors) or "AKShare 探针未返回有效数据",
        }
