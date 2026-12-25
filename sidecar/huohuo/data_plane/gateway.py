"""Route through the account selected for this execution. No reads/writes of legacy bars."""
from __future__ import annotations

import time
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import replace
from datetime import datetime, timedelta
from typing import Callable
from zoneinfo import ZoneInfo

from ..execution import digest
from .bar_cache import DailyBarCache
from .contracts import DataProvider, DataRequest, DataResponse, ProviderUnavailableError
from .dispatch import Execution
from .evidence import SourceLedger
from .rate_limit import CircuitBreaker, TokenBucketLimiter
from .registry import DataProviderRegistry
from .revision_keys import keys as revision_keys
from .routing import plan, validate
from .transport import transport
from .windows import Rejected, check_response

_STATUS = {
    "unknown": "SCOPE_UNKNOWN", "deny": "SCOPE_DENIED", "error": "SCOPE_ERROR",
    "range_exceeded": "RANGE_EXCEEDED", "expired": "SCOPE_EXPIRED", "not_started": "SCOPE_NOT_STARTED",
    "empty": "NO_RECORDS", "incomplete": "INCOMPLETE_WINDOW", "rate_limited": "RATE_LIMITED",
    "disabled": "SOURCE_DISABLED", "upstream_disabled": "UPSTREAM_DISABLED",
    "recipient": "RECIPIENT_DENIED", "fields": "FIELDS_DENIED",
}
_ABORT = ("SOURCE_CHANGED","CANCELLED","BUDGET_EXHAUSTED")


def _failure(exc):
    """Use typed adapter/transport facts only. Provider text is never a fallback condition."""
    from urllib.error import URLError
    from requests import Timeout
    from ..market.http import SourceReadError
    current = exc
    for _ in range(8):
        if isinstance(current,ProviderUnavailableError):
            if current.code in _ABORT:
                raise current
            if current.code.endswith("_TIMEOUT") or current.code == "TIMEOUT":
                return "timeout"
            if current.code in ("TUSHARE_RATE_LIMITED","RATE_LIMITED"):
                return "rate_limited"
        if isinstance(current,(Timeout,TimeoutError)):
            return "timeout"
        if isinstance(current,SourceReadError) and current.status == 429:
            return "rate_limited"
        current = current.reason if isinstance(current,URLError) else current.__cause__
        if not isinstance(current,BaseException):
            break
    return "unavailable"


def _breaker_key(req, route):
    cid = route.account.connection_id
    if req.capability != "security_directory":
        return cid
    # One failing board must not block funds, direct lookups or another owner.
    board = req.params.get("board") if route.upstream == "mainland" else None
    return 'directory:' + digest([req.principal, cid, route.upstream, board, bool(req.symbol)])


class DataGateway:
    def __init__(self, registry: DataProviderRegistry, *, limiter: TokenBucketLimiter | None = None,
                 breaker: CircuitBreaker | None = None, clock: Callable[[],float] = time.monotonic,
                 bar_cache: DailyBarCache | None = None, completed_cutoff: Callable[[],str] | None = None):
        self.registry = registry
        self.ledger = SourceLedger(registry)
        self.limiter = limiter if limiter is not None else TokenBucketLimiter(clock=clock)
        self.breaker = breaker if breaker is not None else CircuitBreaker(clock=clock)
        self.clock = clock
        self.max_requests = 256
        self.bar_cache = bar_cache  # Inspection and user-initiated cleanup only.
        self.completed_cutoff = completed_cutoff
        self._active = ContextVar("source_execution", default=None)

    @property
    def current(self):
        return self._active.get()

    @contextmanager
    def execution(self, *, budget=30., cancelled=None, queue=True, actions=(), connection_ids=(), allowed_upstreams=()):
        run = Execution(self,budget,cancelled=cancelled,queue=queue)
        run.actions = tuple(actions)
        run.connection_ids = tuple(connection_ids)
        run.allowed_upstreams = tuple(allowed_upstreams)
        token = self._active.set(run)
        try:
            yield run
        finally:
            run.cancel()
            self.registry.connections.release(run)
            self._active.reset(token)

    def fetch(self, request: DataRequest) -> DataResponse:
        if self.current is not None:
            return self.current.fetch(request)
        with self.execution() as run:
            return run.fetch(request)

    def resolve_candidates(self, request: DataRequest) -> list[DataProvider]:
        routes, _ = plan(self.registry, request)
        return [self.registry.get_provider(c.adapter_id,request.principal) for c in
                {r.account.connection_id:r.account for r in routes}.values()]

    def _completed_cutoff(self):
        if self.completed_cutoff is not None:
            return self.completed_cutoff()
        now = datetime.now(ZoneInfo("Asia/Shanghai"))
        return (now.date() if now.hour >= 16 else now.date()-timedelta(days=1)).isoformat()

    def _cache_symbol(self, request):
        # Legacy cleanup uses the original owner namespace.
        import hashlib
        if any(meta.provider_kind == "http_custom" for meta in self.registry.metas(request.principal)):
            owner = hashlib.sha256(request.principal.encode()).hexdigest()
            return f"custom:{owner}:{request.symbol}"
        return request.symbol

    def _quota(self, run, request, route):
        run.check()
        validate(self.registry,request,route)
        run.reserve()
        c = route.account
        domain = c.meta.rate_limit_domain
        if domain:
            if c.connection_id != c.adapter_id:
                domain += ":" + c.connection_id
            if not self.limiter.is_configured(domain):
                self.limiter.configure(domain, c.meta.rate_limit_per_sec, c.meta.rate_limit_burst)
            if not self.limiter.acquire(domain, timeout=run.remaining if run.queue else 0):
                raise Rejected("rate_limited","剩余时间不足以等候下一个配额")
        run.check()
        validate(self.registry,request,route)

    def _record(self, run, req, route, reason, message, code=None, source=None, records=(),quality=None):
        reg = self.registry
        cid = route.account.connection_id
        with reg.store.transaction():
            run.check()
            validate(reg,req,route)
            attempt_id = reg.store.repositories.sources.record_attempt(
                principal=req.principal,
                profile=req.profile,
                execution_id=run.execution_id,
                connection_id=cid,
                revision=route.account.revision,
                market=req.market,
                capability=req.capability,
                upstream=route.upstream,
                status="failed" if reason else "adopted",
                reason=reason,
                created_at=reg._now_iso(),
            )
            if quality:
                reg.store.repositories.sources.record_quality(
                    attempt_id, quality["expected"], quality["accepted"], quality["rejected"],
                    quality["reason"],
                )
            if source is not None:
                from .point_in_time import observe
                source["fetched_at"] = reg._now_iso()
                observe(reg.store.repositories,req,source,records)
                self.ledger.adopt(req.principal,source)
            if reason == "rate_limited" and code:
                # A supplier refusal is observable, but a local wait budget is
                # not a supplier failure. Neither may open the circuit.
                health = reg._health(req.principal,cid)
                reg.record_health(req.principal,cid,status="degraded",
                    consecutive_failures=health["consecutive_failures"],
                    circuit_open_until=health["circuit_open_until"],
                    last_error_code=code,last_error_message=message)
                return
            if reason in ("rate_limited","circuit_open"):
                return
            if reason in ("unavailable","timeout","invalid"):
                code = code or ("CONTRACT_MISMATCH" if reason == "invalid" else reason)
                state = self.breaker.record_failure(_breaker_key(req, route),error_code=code,message=message)
                until = 0.
                if state["status"] == "open":
                    until = reg._clock() + max(0., state["circuit_open_until"] - self.breaker._clock())
                reg.record_health(req.principal, cid, status="circuit_open" if until else "degraded",
                                  consecutive_failures=state["consecutive_failures"], circuit_open_until=until,
                                  last_error_code=code, last_error_message=message)
            else:
                self.breaker.record_success(_breaker_key(req, route))
                reg.record_health(req.principal,cid,status="healthy")

    def _dispatch(self, run, req, routes, blocked):
        attempted, reasons = [], dict(blocked)
        reason = next(iter(blocked.values()), "")
        quality = None
        for route in routes:
            c = route.account
            cid = c.connection_id
            run.check()
            self.registry.connections.track(run,c)
            validate(self.registry,req,route)
            error_code = quality = None
            try:
                if not self.breaker.allow_request(_breaker_key(req, route)):
                    raise Rejected("circuit_open","circuit_open")
                self._quota(run, req, route)
                provider = self.registry.get_provider(c.adapter_id,req.principal)
                config = self.registry.get_runtime_config(req.principal,cid)
                # The adapter calls this again before each additional physical request.
                pinned = replace(req, upstream=route.upstream, connection_ids=(cid,) if run.approved else req.connection_ids,
                                 before_request=lambda: self._quota(run, req, route), requested_at=self.registry._clock())
                run.check()
                validate(self.registry,req,route)
                attempted.append(cid)
                def check():
                    run.check()
                    validate(self.registry, req, route)
                with transport(route.upstream,check,pinned.before_request):
                    response = provider.fetch(pinned, config)
                run.check()
                validate(self.registry,req,route)
                check_response(response,pinned,c.adapter_id)
                if "fields" in c.scope:
                    response.records = [{k: row[k] for k in req.required_fields} for row in response.records]
                    response.raw_meta = {}
                response.provenance = route.provenance(req,run.execution_id)
                response.provenance.update(revision_keys(req,response.records,volume_verified=response.volume_verified))
                if run.approved:
                    target = run.approved.target
                    response.provenance.update(agreement=target.scope_key, target=target.key)
                    if target.key.startswith("mandate/"):
                        response.provenance["mandate_revision"] = target.revision
                        if target.scope.get("operation") == "market_quote" and req.capability == "quote_snapshot":
                            from ..research_partner.market_sources import quote_evidence_fields
                            response.provenance["program_fields"] = quote_evidence_fields(
                                response.records[0], target.quote_fields)
                        elif target.scope.get("operation") == "quote_snapshot" and req.capability == "quote_snapshot":
                            response.provenance["program_fields"] = ["price","previous_close"]
                        elif target.scope.get("operation") == "market_technical" and req.capability == "daily_ohlcv":
                            response.provenance["program_fields"] = response.provenance.get("market_fields",{}).get(req.symbol,[])
                if req.as_of:
                    response.provenance.update(as_of=req.as_of,strict_observation=req.strict_observation)
                response.provenance.update(request_digest=digest([req.symbol,req.params,req.expected_sessions,
                    req.as_of,req.strict_observation]),
                    result_digest=digest(response.records), coverage=response.coverage.copy(),
                    endpoint=response.source_endpoint if c.meta.provider_kind == "builtin" and "://" not in response.source_endpoint else c.adapter_id)
            except Rejected as exc:
                reason, message = exc.reason, str(exc)
                quality = exc.quality
            except Exception as exc:
                # Transport exceptions can include credentials, entire URLs and response bodies.
                if isinstance(exc,ProviderUnavailableError) and exc.code in (
                        "TUSHARE_RATE_LIMITED","TUSHARE_NOT_CONFIGURED","SUBPROCESS_TIMEOUT","TUSHARE_TRANSPORT_FAILED"):
                    error_code = exc.code
                reason = _failure(exc)
                if reason == "rate_limited":
                    error_code = error_code or "RATE_LIMITED"
                message = {"timeout":"来源响应超时","rate_limited":"请求限流"}.get(reason,"来源暂时不可用")
            else:
                try:
                    self._record(run,req,route,"","",source=response.provenance,records=response.records)
                except Rejected as exc:
                    reason, message = exc.reason, str(exc)
                else:
                    return response, route
            reasons[cid] = reason if reason == "rate_limited" or req.capability == "security_directory" else message
            self._record(run,req,route,reason,message,error_code,quality=quality)
            fallback = "unavailable" if reason in ("timeout","circuit_open") else reason
            if run.approved and reason == "timeout":
                fallback = "timeout"
            if fallback not in req.fallback_on:
                break
        code = _STATUS.get(reason,"PROVIDER_UNAVAILABLE")
        raise ProviderUnavailableError("没有可用的同口径数据源",code=code,
                                       attempted_providers=attempted,failure_reasons=reasons,quality=quality)
