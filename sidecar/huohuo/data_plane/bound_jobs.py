"""Bind a research job to the approved subscription, including its current trigger."""
from __future__ import annotations

import json

from ..contracts import Invalid
from ..execution import Conflict
from ..index_quotes import is_index
from ..market.source_transitions import source_event_is_current
from ..research_partner.market_freshness import fresh_for_contact
from ..research_partner.market_sources import MARKET_OPERATIONS
from .agreement_routes import status
from .agreement_targets import lookup


def check_sources(target, inputs):
    if not inputs or any(s.get("agreement") != target.scope_key or s.get("target") != target.key for s in inputs):
        raise Invalid("来源依据不属于本版约定")
    if any(not any(all(s[k] == item[k] for k in ("market","capability","asset_class","adjustment"))
                   for s in inputs) for item in target.bindings if item["required"]):
        raise Invalid("缺少本次判断所需的资料")


def check_result(store, target, proof):
    """The original low quote cannot substitute for the new price subscription."""
    if target.reference_id is not None:
        from .watch_inputs import baseline
        from ..execution import digest
        expected = set(map(digest,baseline(store,target)))
        if {digest(s) for s in proof if s.get("target")!=target.key} != expected:
            raise Invalid("做T观察缺少原低吸价依据")
        proof = [s for s in proof if s.get("target")==target.key]
    check_sources(target,proof)


def current(store, principal, key, scope_key):
    reg = store.source_gateway.registry
    try:
        target = lookup(reg,principal,key)
    except Conflict:
        raise Invalid("任务已变化") from None
    if target.state != "tracking" or target.scope_key != scope_key or status(reg,target) != "ready":
        raise Invalid("约定或当前来源已变化")
    return target


def trigger(store, target, eid):
    if not eid or not eid.startswith("SRC_"):
        from .scheduled_checks import inputs
        return None, inputs(store,target,eid)
    db = store.repositories
    row = db.market.event_document(target.principal, target.scope_key, eid)
    if not row or not source_event_is_current(db,eid):
        raise Invalid("这次检查已有新资料")
    document = json.loads(row[0])
    if document.get("scope") != target.scope:
        raise Invalid("资料范围已改变")
    # A bound index uses the calendar in its approved event. Recheck the
    # subscription's own opening status on claim, execution and delivery.
    calendar = None if is_index(target.scope) else store.mandates.service.calendar
    if target.scope["operation"] in MARKET_OPERATIONS | {"quote_snapshot"} and not fresh_for_contact(
            document,target.scope,store.mandates.repo.clock(),calendar):
        raise Invalid("这次检查的依据已过期")
    inputs = store.source_gateway.ledger.check(target.principal,"source_event",eid,target.actions,
                                               session=target.key,result=document)
    check_sources(target,inputs)
    return document, inputs


def attach(store, row):
    """Called by the scheduler before creating an execution, inside its transaction."""
    reg = store.source_gateway.registry
    key, p = "mandate/"+row["mandate_id"], row["principal_id"]
    target = lookup(reg,p,key)
    if not target.current or status(reg,target) != "ready":
        return False
    from .comparisons import read, rebuild
    try:
        read(store,target,row["action"])
    except Invalid:
        rebuild(store,target)
        return False
    try:
        trigger(store,target,row["trigger_event_id"])
    except Invalid:
        store.repositories.jobs.cancel(row["job_id"])
        return False
    store.repositories.jobs.bind_sources(row["job_id"], p, key, target.scope_key)
    return True


def resolve(store, execution_id):
    db = store.repositories
    row = db.jobs.execution_binding(execution_id)
    if not row:
        return None, None, []
    if not row["scope_key"]:
        raise Invalid("旧任务还没有确认来源")
    target = current(store,row["principal"],row["target"],row["scope_key"])
    if target.kind != "strategy" and (row["mandate_id"] != target.id or row["revision"] != target.revision
                                      or row["generation"] != target.generation):
        raise Invalid("委托版本已改变")
    document, inputs = trigger(store,target,row["trigger_event_id"])
    from .comparisons import read
    _, baseline = read(store,target,row["action"])
    return target,document,inputs+baseline


def available(store, execution_id, *, claiming=False):
    from ..research_partner.intraday import closed_for_execution
    if claiming and closed_for_execution(store.mandates, store.repositories, execution_id, store.mandates.repo.clock()):
        return False
    try:
        return resolve(store,execution_id)[0] is not None
    except Invalid:
        return False


def adopt_result(store, row, result):
    target, _, _ = resolve(store,row["execution_id"])
    proof = store.source_gateway.ledger.check(target.principal,"execution",row["execution_id"],target.actions,
                                              session=row["attempt_id"],result=result)
    check_result(store,target,proof)
    return proof
