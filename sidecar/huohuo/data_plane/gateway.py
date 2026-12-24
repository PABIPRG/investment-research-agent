# -*- coding: utf-8 -*-
"""数据网关：按优先级路由、同口径校验、限流熔断与逐源降级，并可选绑定日线缓存。

绝不混用不同复权口径或未经核验的量单位数据；错误消息一律脱敏。
缓存规则：
- 命中（hit）时零上游调用、零限流令牌消耗；
- 增量（incremental）只向上游请求缺口区间，成功后与缓存合并落盘；
- 全量（full）成功后落盘；qfq/hfq 整窗覆盖，空响应清空陈旧复权缓存；
- 上游失败时异常照常抛出，绝不返回或落盘半截缓存。
"""

from __future__ import annotations

import time
from dataclasses import replace
from datetime import datetime, timedelta
from typing import Any, Callable
from zoneinfo import ZoneInfo

from .bar_cache import DailyBarCache
from ..contracts import Invalid
from .config import is_configured, redact_message
from .contracts import (
    SUPPORTED_PROVIDER_KINDS,
    ContractMismatchError,
    DataProvider,
    DataRequest,
    DataResponse,
    ProviderUnavailableError,
)
from .providers.common import parse_day
from .rate_limit import CircuitBreaker, TokenBucketLimiter
from .registry import DataProviderRegistry

_CACHE_CAPABILITIES = ("daily_ohlcv", "index_daily")
_ADJUSTED = ("qfq", "hfq")


class DataGateway:
    """把一次数据请求安全地路由到已启用的同口径数据源。"""

    def __init__(
        self,
        registry: DataProviderRegistry,
        *,
        limiter: TokenBucketLimiter | None = None,
        breaker: CircuitBreaker | None = None,
        clock: Callable[[], float] = time.monotonic,
        bar_cache: DailyBarCache | None = None,
        completed_cutoff: Callable[[], str] | None = None,
    ) -> None:
        self.registry = registry
        self.limiter = limiter if limiter is not None else TokenBucketLimiter(clock=clock)
        self.breaker = breaker if breaker is not None else CircuitBreaker(clock=clock)
        self.clock = clock
        self.bar_cache = bar_cache
        self.completed_cutoff = completed_cutoff

    # ── 候选解析 ────────────────────────────────────────────────────

    def resolve_candidates(self, request: DataRequest) -> list[DataProvider]:
        """已注册、当前版本支持、已启用、已配置且口径匹配的实例，按优先级排序。"""

        preferences = self.registry.preferences(request.principal)
        candidates: list[tuple[int, str, DataProvider]] = []
        for meta in self.registry.metas(request.principal):
            provider = self.registry.get_provider(meta.provider_id, request.principal)
            if provider is None:
                continue
            if meta.provider_kind not in SUPPORTED_PROVIDER_KINDS:
                continue
            preference = preferences.get(meta.provider_id) or {
                "enabled": meta.default_enabled,
                "priority": meta.default_priority,
            }
            if not preference["enabled"]:
                continue
            config = self.registry.get_runtime_config(request.principal, meta.provider_id)
            if not is_configured(meta, config):
                continue
            if request.capability not in meta.capabilities:
                continue
            if request.asset_class not in meta.asset_classes:
                continue
            if request.capability == "daily_ohlcv" and request.adjustment not in meta.adjustments:
                continue
            if request.requires_volume_verified and not meta.supports_volume_verified:
                continue
            candidates.append((int(preference["priority"]), meta.provider_id, provider))
        candidates.sort(key=lambda item: (item[0], item[1]))
        return [item[2] for item in candidates]

    # ── 抓取 ────────────────────────────────────────────────────────

    def _contract_problem(self, response: Any, request: DataRequest, provider_id: str) -> str | None:
        if not isinstance(response, DataResponse):
            return "响应不符合 DataResponse 契约"
        if response.provider_id != provider_id:
            return f"响应 provider_id ({response.provider_id}) 与候选 ({provider_id}) 不一致"
        if response.capability != request.capability:
            return f"响应能力 {response.capability} 与请求 {request.capability} 不一致"
        if response.asset_class != request.asset_class:
            return f"响应资产类别 {response.asset_class} 与请求 {request.asset_class} 不一致"
        if request.capability == "daily_ohlcv" and response.adjustment != request.adjustment:
            return f"响应复权口径 {response.adjustment} 与请求 {request.adjustment} 不一致"
        if request.requires_volume_verified and not (
            response.volume_verified is True
            and response.volume_unit not in ("", "unknown")
            and bool(response.volume_unit_evidence)
        ):
            return "请求要求成交量单位经核验，但响应未提供核验证据"
        return None

    def _record_failure(
        self,
        principal: str,
        provider_id: str,
        error_code: str,
        message: str,
    ) -> None:
        state = self.breaker.record_failure(provider_id, error_code=error_code, message=message)
        breaker_clock = getattr(self.breaker, "_clock", self.clock)
        open_until_epoch = (
            self.registry._clock() + max(0.0, float(state["circuit_open_until"]) - breaker_clock())
            if state["status"] == "open"
            else 0.0
        )
        self.registry.record_health(
            principal,
            provider_id,
            status="circuit_open" if state["status"] == "open" else "degraded",
            consecutive_failures=int(state["consecutive_failures"]),
            circuit_open_until=open_until_epoch,
            last_error_code=error_code,
            last_error_message=message,
        )

    def _fetch_from_candidates(self, request: DataRequest) -> DataResponse:
        """遍历同口径候选；任一源成功即返回，全部失败抛 ProviderUnavailableError。"""

        candidates = self.resolve_candidates(request)
        attempted: list[str] = []
        reasons: dict[str, str] = {}
        for provider in candidates:
            meta = self.registry.get_meta(provider.meta.provider_id, request.principal) or provider.meta
            provider_id = meta.provider_id
            if not self.breaker.allow_request(provider_id):
                reasons[provider_id] = "circuit_open"
                continue
            domain = meta.rate_limit_domain
            if domain:
                if not self.limiter.is_configured(domain):
                    self.limiter.configure(domain, meta.rate_limit_per_sec, meta.rate_limit_burst)
                if not self.limiter.try_acquire(domain):
                    reasons[provider_id] = "rate_limited"
                    continue
            attempted.append(provider_id)
            config = self.registry.get_runtime_config(request.principal, provider_id)
            secrets = [
                config[key]
                for key in sorted(meta.secret_fields())
                if isinstance(config.get(key), str)
            ]
            try:
                response = provider.fetch(request, config)
                problem = self._contract_problem(response, request, provider_id)
            except Exception as exc:
                message = redact_message(str(exc) or type(exc).__name__, secrets)
                error_code = getattr(exc, "code", None) or type(exc).__name__
                self._record_failure(request.principal, provider_id, error_code, message)
                reasons[provider_id] = message
                continue
            if problem is not None:
                error = ContractMismatchError(problem, provider_id=provider_id)
                message = redact_message(str(error), secrets)
                self._record_failure(request.principal, provider_id, error.code, message)
                reasons[provider_id] = message
                continue
            self.breaker.record_success(provider_id)
            self.registry.record_health(
                request.principal,
                provider_id,
                status="healthy",
                consecutive_failures=0,
                circuit_open_until=0.0,
            )
            return response
        raise ProviderUnavailableError(
            "没有可用的同口径数据源",
            attempted_providers=attempted,
            failure_reasons=reasons,
        )

    # ── 日线缓存集成 ────────────────────────────────────────────────

    def _cache_applicable(self, request: DataRequest) -> bool:
        return (
            self.bar_cache is not None
            and request.capability in _CACHE_CAPABILITIES
            and bool(request.symbol)
            and bool(request.start_date)
            and bool(request.end_date)
            and not (isinstance(request.params, dict) and request.params.get("bypass_cache"))
        )

    def _completed_cutoff(self) -> str:
        """已完成交易日截断；未注入时按上海时区 16:00 分界，盘中未收盘不固化今日。"""

        if self.completed_cutoff is not None:
            return self.completed_cutoff()
        now = datetime.now(ZoneInfo("Asia/Shanghai"))
        return (now.date() if now.hour >= 16 else now.date() - timedelta(days=1)).isoformat()

    @staticmethod
    def _cache_record(row: dict[str, Any]) -> dict[str, Any]:
        """缓存行 → 响应记录：统一 date 键并保留来源与量核验证据。"""

        record: dict[str, Any] = {
            "date": row.get("trade_date"),
            "open": row.get("open"),
            "high": row.get("high"),
            "low": row.get("low"),
            "close": row.get("close"),
            "volume": row.get("volume"),
            "amount": row.get("amount"),
        }
        provider_id = row.get("provider_id")
        if provider_id is not None:
            record["provider_id"] = provider_id
        record["volume_verified"] = bool(row.get("volume_verified"))
        unit = row.get("volume_unit")
        if unit is not None:
            record["volume_unit"] = unit
        evidence = row.get("volume_unit_evidence")
        if evidence is not None:
            record["volume_unit_evidence"] = evidence
        updated_at = row.get("updated_at")
        if updated_at is not None:
            record["updated_at"] = updated_at
        return record

    def _response_from_cache(self, request: DataRequest, plan: dict[str, Any]) -> DataResponse:
        provider_id = plan.get("provider_id")
        meta = self.registry.get_meta(provider_id, request.principal) if provider_id else None
        records = [self._cache_record(row) for row in plan.get("cached_records") or ()]
        return DataResponse(
            provider_id=provider_id or "sqlite.market_daily_bars",
            tier=meta.tier if meta is not None else "L1",
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            volume_verified=bool(plan.get("volume_verified")),
            volume_unit=plan.get("volume_unit") or "unknown",
            volume_unit_evidence=plan.get("volume_unit_evidence"),
            source_endpoint="sqlite.market_daily_bars",
            observed_at=plan.get("updated_at") or "",
            cache_hit=True,
            raw_meta={
                "cache": "hit",
                "effective_end": plan.get("effective_end"),
                "cached_bars": len(records),
            },
        )

    def _merge_window_records(
        self,
        cached_rows: list[dict[str, Any]],
        new_records: list[Any],
        start_date: str,
        end_date: str,
    ) -> list[dict[str, Any]]:
        """按 date 去重（新记录优先）、升序、过滤在 [start_date, end_date] 内。"""

        merged: dict[str, dict[str, Any]] = {}
        for row in cached_rows:
            if not isinstance(row, dict):
                continue
            day = parse_day(row.get("trade_date"))
            if day is None or not (start_date <= day <= end_date):
                continue
            merged[day] = self._cache_record(row)
        for record in new_records:
            if not isinstance(record, dict):
                continue
            day = parse_day(record.get("date") or record.get("trade_date") or record.get("日期"))
            if day is None or not (start_date <= day <= end_date):
                continue
            normalized = dict(record)
            normalized["date"] = day
            merged[day] = normalized
        return [merged[key] for key in sorted(merged)]

    def _cache_symbol(self, request: DataRequest) -> str:
        # 自定义数据源可能包含私有行情，不能进入所有 principal 共用的证券缓存。
        import hashlib
        if any(meta.provider_kind == "http_custom" for meta in self.registry.metas(request.principal)):
            owner = hashlib.sha256(request.principal.encode()).hexdigest()
            return f"custom:{owner}:{request.symbol}"
        return request.symbol

    def _cache_plan(self, request: DataRequest, cutoff: str) -> dict[str, Any] | None:
        """缓存规划；缓存层拒绝（如非法日期）时返回 None，退回上游直连。"""

        if self.bar_cache is None:  # pragma: no cover - _cache_applicable 已保证
            return None
        raw_sessions = request.params.get("expected_sessions") if isinstance(request.params, dict) else None
        expected_sessions = raw_sessions if isinstance(raw_sessions, list) else None
        try:
            return self.bar_cache.plan_fetch(
                self._cache_symbol(request),
                request.asset_class,
                request.adjustment,
                request.start_date,
                request.end_date,
                completed_cutoff=cutoff,
                expected_sessions=expected_sessions,
                requires_volume_verified=request.requires_volume_verified,
            )
        except Invalid:
            return None

    def fetch(self, request: DataRequest) -> DataResponse:
        """日线请求先查缓存规划；命中零上游调用，其余按规划抓取并落盘。"""

        if self._cache_applicable(request):
            candidates = self.resolve_candidates(request)
            if not candidates:
                raise ProviderUnavailableError(
                    "没有可用的同口径数据源", attempted_providers=[], failure_reasons={}
                )
            preferred_provider_id = candidates[0].meta.provider_id
            cutoff = self._completed_cutoff()
            plan = self._cache_plan(request, cutoff)
            if (plan is not None and plan.get("mode") in ("hit", "incremental")
                    and plan.get("provider_id") != preferred_provider_id):
                plan = {"mode": "full", "replace_window": True}
            if plan is not None and plan["mode"] == "hit":
                return self._response_from_cache(request, plan)
            upstream = request
            if plan is not None and plan["mode"] == "incremental":
                upstream = replace(
                    request, start_date=plan["fetch_start"], end_date=plan["fetch_end"]
                )
            response = self._fetch_from_candidates(upstream)
            if plan is None:
                return response
            if plan["mode"] == "incremental":
                return self._persist_incremental(request, response, plan, cutoff)
            return self._persist_full(request, response, cutoff, plan)
        return self._fetch_from_candidates(request)

    def _persist_incremental(
        self,
        request: DataRequest,
        response: DataResponse,
        plan: dict[str, Any],
        cutoff: str,
    ) -> DataResponse:
        """增量抓取成功后：仅落盘新记录，并返回窗口内合并结果。"""

        if self.bar_cache is None:  # pragma: no cover - _cache_applicable 已保证
            raise ProviderUnavailableError("日线缓存不可用", code="CACHE_UNAVAILABLE")
        written = self.bar_cache.upsert_bars(
            self._cache_symbol(request),
            request.asset_class,
            request.adjustment,
            response.records,
            provider_id=response.provider_id,
            volume_verified=response.volume_verified,
            volume_unit=response.volume_unit,
            volume_unit_evidence=response.volume_unit_evidence,
            replace_window=False,
            completed_cutoff=cutoff,
        )
        merged = self._merge_window_records(
            plan.get("cached_records") or [], response.records, request.start_date, request.end_date
        )
        return DataResponse(
            provider_id=response.provider_id,
            tier=response.tier,
            capability=request.capability,
            records=merged,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            currency=response.currency,
            timezone=response.timezone,
            volume_verified=response.volume_verified,
            volume_unit=response.volume_unit,
            volume_unit_evidence=response.volume_unit_evidence,
            source_endpoint=response.source_endpoint,
            observed_at=response.observed_at,
            cache_hit=False,
            warnings=list(response.warnings),
            raw_meta={
                **response.raw_meta,
                "cache": "incremental",
                "fetch_start": plan.get("fetch_start"),
                "cached_bars": len(plan.get("cached_records") or []),
                "written_bars": written,
            },
        )

    def _persist_full(self, request: DataRequest, response: DataResponse, cutoff: str, plan: dict[str, Any] | None = None) -> DataResponse:
        """全量抓取成功后落盘；qfq/hfq 整窗覆盖，空响应清空陈旧复权缓存。"""

        if self.bar_cache is None:  # pragma: no cover - _cache_applicable 已保证
            raise ProviderUnavailableError("日线缓存不可用", code="CACHE_UNAVAILABLE")
        if (request.adjustment in _ADJUSTED or (plan or {}).get("replace_window")) and not response.records:
            self.bar_cache.invalidate(
                self._cache_symbol(request), asset_class=request.asset_class, adjustment=request.adjustment
            )
        else:
            self.bar_cache.upsert_bars(
                self._cache_symbol(request),
                request.asset_class,
                request.adjustment,
                response.records,
                provider_id=response.provider_id,
                volume_verified=response.volume_verified,
                volume_unit=response.volume_unit,
                volume_unit_evidence=response.volume_unit_evidence,
                replace_window=request.adjustment != "none" or bool((plan or {}).get("replace_window")),
                completed_cutoff=cutoff,
            )
        return response