"""One lease per subscription, with independent progress and immutable accepted events."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from ..contracts import Invalid, canonical
from ..execution import Conflict, digest
from ..index_quotes import is_index
from ..market.calendar import CalendarUnavailable
from ..market.source_transitions import record_source_transition
from ..research_partner.market_freshness import fresh_for_contact
from ..research_partner.market_sources import MARKET_OPERATIONS, content_version
from ..research_partner.models import EventEnvelope
from ..research_partner.sources import DISCOVERY_INTERVAL, HOOK, HOOKS
from ..research_partner import intraday, source_adapters
from .agreement_routes import status
from .agreement_targets import mandates
from .approved_execution import execution
from .contracts import ProviderUnavailableError
from .tasks import RuntimeCalendar, collect_document, waiting


def _reserve(core, registry, principal, now):
    from .scheduled_checks import due
    db = registry.store.repositories
    scheduled = due(registry.store,now)
    for target in sorted(mandates(registry,principal),key=lambda t:t.id not in scheduled):
        schedule = scheduled.get(target.id)
        if (target.state != "tracking" or (not schedule and target.detail["mode"] != "condition") or not target.current
                or core.position_risk.reason(target.id)):
            continue
        operation = target.scope["operation"]
        if not schedule and operation in intraday.INTERVALS and source_adapters.quote_session_date(now) is None:
            continue  # A market break never consumes the account's quota or a lease.
        interval = 60 if schedule else DISCOVERY_INTERVAL.get(operation,60 if operation == "market_quote" else 300)
        old = db.discovery.checked_at(principal, target.scope_key)
        if old and now - old[0] < interval and not db.discovery.needs_recheck(principal, target.key):
            continue
        if status(registry,target) != "ready":
            continue
        if db.discovery.has_lease(principal, target.key, now):
            continue
        lease = uuid.uuid4().hex
        db.discovery.reserve(principal, target.key, target.scope_key, lease, now+45)
        return target,lease,schedule
    return None


def _version(scope, document):
    op = scope["operation"]
    if op == "market_quote":
        # Only admitted rule inputs can change a quote. Preserve existing price-only versions.
        item = document["values"]["items"][0]
        inputs = [scope, float(item["price"]), item["units"]["price"]]
        for key, unit in sorted(item["units"].items()):
            if key != "price":
                inputs.append([key, float(item[key]), unit])
        return digest(inputs)
    if op in MARKET_OPERATIONS:
        return content_version(document)
    return digest(document["values"])


def _pending_replacement(core, target, version):
    """A new valid quote can replace unusable, unfinished work at the same price.

    A completed decision or an unknown delivery must never be replayed just because
    a relay, credential or timestamp changed.
    """
    from .bound_jobs import trigger
    db = core.store.repositories
    row = db.discovery.pending_replacement(target.principal, target.scope_key, version, target.id)
    if row:
        try:
            trigger(core.store,target,row[0])
        except Invalid:
            return row[0]


def _cancel_previous(core, target, eid):
    db = core.store.repositories
    executions = db.discovery.superseded_executions(target.principal, target.key, target.scope_key, eid)
    for row in executions:
        core.repo.cancel_job(target.principal,row[0],reason="superseded")


def _accept(core, run, target, document, calendar):
    db = core.store.repositories
    p, scope, key = target.principal, target.scope, target.scope_key
    op = scope["operation"]
    if (document.get("scope") != scope or document.get("status") != "ok" or
            (op in intraday.INTERVALS and intraday.session_state(core.repo.clock(),calendar) != "open") or
            op in MARKET_OPERATIONS | {"quote_snapshot"} and
            not fresh_for_contact(document,scope,core.repo.clock(),calendar)):
        raise Invalid("资料时效或口径不符")
    now = datetime.fromtimestamp(core.repo.clock(),timezone.utc)
    ledger = run.gateway.ledger
    ledger.authorize(p,run.sources,target.actions)
    if op=="announcements":
        from .filings import new_publications
        if not new_publications(core.store,target,document):
            return False
    version = _version(scope,document)
    when = document.get("data_as_of")
    if when:
        row = db.discovery.latest_observation(p, key)
        observed = datetime.fromisoformat(when)
        if not observed.tzinfo or (row and observed.timestamp() < row[0]):
            raise Invalid("已收到更新资料")
        if is_index(scope) and row and observed.timestamp() == row[0]:
            head = db.market.index_head(p, key, op)
            if not head or head[2] == "conflict" or head[1] != document["values"]["items"][0]["price"]:
                return None
        db.discovery.record_observation(p, key, observed.timestamp(), canonical(run.sources))
    eid, changed = record_source_transition(db,principal=p,scope_key=key,entity_id=scope["entity_id"],
        source=op,version=version,document=document,observed_at=now.isoformat(),
        replace_pending=_pending_replacement(core,target,version))
    if changed:
        _cancel_previous(core,target,eid)
        ledger.bind(p,target.key,"source_event",eid,run.sources,document,role="trigger")
        core.store.record_event(EventEnvelope(event_id=eid,hook_type=HOOKS.get(op,HOOK),
            producer="market-source" if op in MARKET_OPERATIONS else "financial-source",
            occurred_at=now,observed_at=now,source_version=version,content_hash=version,
            subject_ids=[scope["entity_id"]],payload={"principal":p, "scope_key":digest(scope),
                "bound_mandate_id":target.id, "agreement":key,
                "version_kind":"content_hash","source_version":version}))
    return changed


def discover(core):
    store, principal = core.store, core.store.source_principal
    gateway, now = store.source_gateway, core.repo.clock()
    db = store.repositories
    with store.transaction():
        slot = _reserve(core,gateway.registry,principal,now)
        if not slot:
            return {"checked":False,**waiting(store,principal)}
    target, lease, schedule = slot

    def cancelled():
        return db.discovery.lease_current(principal, target.key, lease, core.repo.clock()) is None

    outcome, detail = "unavailable", "资料未核实，暂时无法判断"
    try:
        with execution(gateway,target,cancelled=cancelled) as run:
            calendar = RuntimeCalendar(gateway,principal)
            if any(b["capability"] == "trading_calendar" for b in target.bindings):
                calendar.refresh()
            if schedule:
                from .scheduled_checks import advance
                with store.transaction():
                    emitted = advance(core,run,target,schedule,calendar)
                    _finish(db,target,lease,now,"ok","已核对本次日程的交易日")
                    return {"checked":True,"status":"ok","calendar":"available","emitted":emitted}
            if (target.scope["operation"] in intraday.INTERVALS
                    and not source_adapters.quote_session(now,calendar)):
                outcome,detail = "idle","非交易时段，暂缓检查"
            else:
                document = collect_document(run,target.scope,principal,core.market,calendar)
                with store.transaction():
                    run.check()
                    changed = _accept(core,run,target,document,calendar)
                    if changed is None:
                        _finish(db,target,lease,now,"conflict","同一时间的指数点位有冲突，等待新行情")
                        return {"checked":True,"status":"conflict"}
                    outcome,detail = "ok", "已接收新资料" if changed else "已核对，内容未变化"
                    _finish(db,target,lease,now,outcome,detail)
                    return {"checked":True,"status":outcome,"changed":changed}
    except CalendarUnavailable:
        outcome, detail = "calendar_unavailable", "约定的交易日历尚未核实"
    except (Invalid,Conflict,ProviderUnavailableError,ValueError,TypeError,KeyError):
        pass
    with store.transaction():
        from .agreement_targets import lookup
        try:
            current = lookup(gateway.registry,principal,target.key)
            stale = current.scope_key != target.scope_key or status(gateway.registry,current) != "ready"
        except (Invalid,Conflict):
            stale = True
        if stale or cancelled():
            db.discovery.release(lease)
            return {"checked":True,"status":"cancelled"}
        _finish(db,target,lease,now,outcome,detail)
    return {"checked":True,"status":outcome}


def _finish(db,target,lease,now,outcome,detail):
    if db.discovery.release(lease) != 1:
        raise Conflict("检查已失效")
    db.discovery.clear_recheck(target.principal, target.key)
    if is_index(target.scope) and outcome not in ("ok", "conflict"):
        old = db.discovery.check(target.principal, target.scope_key)
        if old and old["status"] == "conflict":
            # An outage provides no newer point that could resolve the conflict.
            outcome, detail = "conflict", old["detail"]
    db.discovery.mark_checked(target.principal, target.scope_key, now, outcome, detail)
