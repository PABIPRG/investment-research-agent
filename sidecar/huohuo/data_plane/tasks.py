"""Source checks at the existing job, model, evidence and delivery boundaries."""
from __future__ import annotations

from datetime import date, datetime, timezone

from ..contracts import Invalid
from ..execution import Conflict, digest
from ..market.calendar import CalendarUnavailable
from .contracts import DataRequest, ProviderUnavailableError
from .evidence import SESSION_ACTIONS
from .routing import plan, recheck

WAITING = "取数已暂停。委托保留，绑定资料源后才能继续跟进。"
RESEARCH = (*SESSION_ACTIONS, "local", "compute", "retain")
STRATEGY = ("query", "local", "compute", "backtest", "evidence", "derived", "retain")
_CAPABILITIES = {
    "quote_snapshot": "quote_snapshot", "market_quote": "quote_snapshot",
    "company_profile": "company_profile", "financial_summary": "financial_summary",
    "market_technical": "daily_ohlcv", "market_brief": "quote_snapshot", "news": "news",
    "announcements": "announcements",
}


def waiting(store, principal):
    from .agreement_targets import mandates as records
    gateway = getattr(store, "source_gateway", None)
    if gateway:
        mandates = sum(t.state == "tracking" and not t.current for t in records(gateway.registry,principal))
    else:
        mandates = store.repositories.agreements.waiting_count(principal)[0]
    return {"status": "waiting_for_binding" if mandates else "ok",
            "mandates": mandates, "reason": WAITING if mandates else ""}


def blocked(store, db, row):
    gateway = getattr(store, "source_gateway", None)
    if not gateway:
        return False
    import json
    scope = json.loads(row["scope"])
    if db.jobs.has_execution(row["id"]):
        from .bound_jobs import available
        return not available(store,row["id"])
    if scope.get("kind") == "strategy":
        return True
    cap = _CAPABILITIES.get(scope.get("operation"))
    if not cap:
        return True
    req = DataRequest(cap, principal=row["principal"], actions=RESEARCH,
                      adjustment="qfq" if cap == "daily_ohlcv" else "none")
    return not plan(gateway.registry, req)[0]


def check_strategy_action(store,action,payload):
    if not getattr(store,"source_gateway",None):
        return
    if (action == "schedule" and payload.get("enabled") and payload.get("strategy_ids")
            and payload.get("actions") in (["backtest"],["backtest","shadow"]) and not payload.get("event_candidates")
            and not payload.get("archive_recall")):
        return
    if ((action == "schedule" and payload.get("enabled"))
            or action in ("events","recall","evolve","apply","accept_suggestion")):
        raise Invalid("策略尚未绑定资料源，不能开启后台采集或沿用旧行情。已有计划仍可停止。")


def notification_allowed(store, queue, mode=None):
    gateway = getattr(store, "source_gateway", None)
    if not gateway or queue["source_kind"] == "attention":
        return True
    try:
        if mode == "due_reminder":
            from .scheduled_checks import reminder_allowed
            return reminder_allowed(store,queue)
        expected = None
        if queue["source_kind"] == "strategy_signal":
            from .bound_jobs import current,check_sources
            from ..strategies.tracking import active
            from .mandate_reads import signal_record
            owner = queue["principal"]
            docs,strategy,expected = signal_record(store,queue)
            if not strategy.get("execution_policy",{}).get("signal_notifications"):
                return False
        proof = gateway.ledger.check(queue["principal"], "decision", queue["decision_id"],
                                     ("notify",), recipient=queue["channel"],result=expected)
        if queue["source_kind"] == "strategy_signal":
            key = "strategy/"+expected["strategy_id"]
            inputs = [s for s in proof if s.get("target")==key]
            if not inputs:
                return False
            target = current(store,owner,key,inputs[0]["agreement"])
            check_sources(target,inputs)
            meta = docs.get("shadows","meta:"+target.id)
            if not active(docs,target) or meta.get("last_run")!=expected["run_id"]:
                return False
            gateway.ledger.authorize(owner,proof,target.actions)
        if queue["source_kind"] == "mandate":
            from .bound_jobs import check_result, resolve
            job_id = gateway.ledger.rows(queue["principal"],"decision",queue["decision_id"])[0]["session"]
            execution = store.repositories.jobs.execution_for_mandate(job_id, queue["mandate_id"])
            if not execution:
                return False
            target, _, _ = resolve(store,execution[0])
            check_result(store,target,proof)
            gateway.ledger.authorize(queue["principal"],proof,target.actions)
    except (Invalid,Conflict):
        return False
    return True


def collect_document(run, scope, principal, market, calendar, execution_at=None):
    from ..research import _finish_quote, number, utc_now
    from ..research_entities.bounded import collect
    from ..research_partner.market_sources import collect_market, MARKET_OPERATIONS
    operation = scope["operation"]
    code = scope["entity_id"].rsplit(":", 1)[-1]
    if operation=="announcements":
        from .filings import collect as filings
        document = filings(run,scope,principal)
    elif operation in MARKET_OPERATIONS:
        document = collect_market(scope, market, calendar, execution_at=execution_at)
    elif operation == "quote_snapshot":
        response = run.fetch(DataRequest("quote_snapshot", code, principal=principal,
                                         params={"normalized": True, "codes": [code]}))
        source = response.provenance["upstream"]
        quote = response.records[0]
        raw = {k: quote.get(k) for k in ("code","price","previous_close","as_of","name")}
        document = _finish_quote(
            {"schema_version":1,"scope":scope,"observed_at":utc_now(),"method":"quote_delta_v1","limitations":[]},
            raw, "data_plane://" + source + "/quote_snapshot", source=source,
            name=quote.get("name") or code, price=number(quote.get("price")),
            previous=number(quote.get("previous_close")), as_of=quote.get("as_of"))
        if run.approved:
            document["schema_version"] = 2
            from ..research_partner.source_adapters import validate_quote_document
            validate_quote_document(document,scope)
        else:
            document.pop("raw", None)
    else:
        response = run.fetch(DataRequest(operation, code, principal=principal))
        rows = response.records[:1]
        if operation == "financial_summary":
            if response.provenance["upstream"] != "sina":
                raise Invalid("该来源的财务摘要口径尚未核实")
            rows = [{"指标":r["指标"],scope["period"]:r[scope["period"]]} for r in response.records
                    if r.get("指标") == scope["metric"] and scope["period"] in r]
        elif response.provenance["upstream"] != "cninfo":
            raise Invalid("公司资料来源待核实")
        document = collect(scope, loader=lambda _: {"code":code,"records":rows})
        document["source"] = response.source_endpoint.replace(":", ".")
        if operation == "financial_summary":
            document["source"] = "akshare.stock_financial_abstract"
    if document.get("status") != "ok" or not run.sources:
        raise Invalid("本次资料未核实，未写入研究依据")
    run.check()
    if operation == "market_quote" and run.approved:
        from ..research_partner.market_sources import price_evidence
        return price_evidence(document, run.approved.target.quote_fields)
    return document


def collect_attempt(server, job, attempt, token, *, program=False):
    """An event consumes its own accepted observation. Other jobs take a new reading."""
    repo, core = server.repo, server.mandates
    scope, principal = job["scope"], server.config["principal"]
    gateway = core.store.source_gateway

    def cancelled():
        try:
            repo.active(attempt, token)
            return False
        except (Conflict, PermissionError):
            return True

    with repo.session() as db:
        _, row = repo._active(db, attempt, token)
        if row["principal"] != principal or blocked(core.store, db, row):
            raise Invalid(WAITING)
        from .bound_jobs import resolve
        target, accepted, inputs = resolve(core.store,row["id"])
        if target and not program and "model" not in target.actions:
            raise Invalid("这次检查仅允许程序核对，不向模型提供数据")
    from .approved_execution import execution
    context = execution(gateway,target,cancelled=cancelled) if target else gateway.execution(
        actions=RESEARCH,cancelled=cancelled)
    with context as run:
        try:
            run.owner = "execution/"+job["execution_id"]
            run.sources.extend(inputs)
            if accepted is not None:
                document = accepted
            else:
                calendar = server.calendar
                if target and (scope["operation"]=="market_brief" or
                        (not inputs and scope["operation"] in ("market_quote", "quote_snapshot")
                         and any(b["capability"]=="trading_calendar" for b in target.bindings))):
                    calendar = RuntimeCalendar(gateway,principal)
                    calendar.refresh()
                document = collect_document(run,scope,principal,server.market,calendar,job["created_at"])
            return repo.save_evidence(attempt, token, document, source_run=run)
        except CalendarUnavailable as exc:
            raise Invalid("约定的交易日历尚未核实") from exc
        except ProviderUnavailableError as exc:
            if exc.code == "CANCELLED":
                raise Conflict("执行已取消") from None
            raise Invalid("本次资料不可用，请核对来源、权限和额度") from exc


class RuntimeCalendar:
    """No legacy disk fallback. Scheduler snapshots require an explicit automatic-use grant."""
    def __init__(self, gateway, principal):
        self.gateway = gateway
        self.principal = principal
        self._snapshot = None

    def refresh(self, *, force=False):
        self._snapshot = None
        actions = ("query", "local", "scheduled")
        try:
            data = self.gateway.fetch(DataRequest("trading_calendar", principal=self.principal, actions=actions))
            days = sorted({date.fromisoformat(r["trade_date"]).isoformat() for r in data.records})
            if not days:
                raise ValueError()
            doc = {"trading_days": days, "coverage_start":days[0], "coverage_end":days[-1],
                   "observed_at":datetime.now(timezone.utc).isoformat(), "source":data.provenance["upstream"]}
            self._snapshot = (data.provenance, frozenset(days), self.gateway.registry._clock())
            return doc
        except (ProviderUnavailableError, ValueError, KeyError, TypeError):
            raise CalendarUnavailable("交易日历未核实") from None

    def is_trading_day(self, day):
        if not self._snapshot or not isinstance(day,date) or isinstance(day,datetime):
            raise CalendarUnavailable("交易日历未刷新")
        proof, days, clock = self._snapshot
        if not 0 <= self.gateway.registry._clock() - clock <= 86400 or not min(days) <= day.isoformat() <= max(days):
            raise CalendarUnavailable("日期超出范围")
        try:
            recheck(self.gateway.registry, self.principal, proof, proof["actions"])
        except ProviderUnavailableError:
            raise CalendarUnavailable("日历来源已变化") from None
        return day.isoformat() in days
