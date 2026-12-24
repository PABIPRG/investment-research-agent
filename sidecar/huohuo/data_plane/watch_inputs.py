"""A T observation uses the original low quote and a separately agreed current price."""
from __future__ import annotations

import json

from ..contracts import Invalid
from ..execution import digest
from .history import verified_execution

UNAVAILABLE = "低吸参考价的来源或使用范围已变化，本次做T观察无法继续。"
FOLLOWUP = "后续报价来源暂不可用，做T观察已暂停，请核对本次观察的资料源。"
WAITING = "做T观察尚未开始，请为本次观察选择资料源。"


def reference(store, principal, decision_id, actions, *, target=None, chat=None):
    """Verify the original accepted decision. A newer tick does not replace its price."""
    db = store.repositories
    row = db.watches.decision_inputs(principal, decision_id)
    if not row:
        raise Invalid(UNAVAILABLE)
    ledger = store.source_gateway.ledger
    proof = ledger.check(principal,"decision",decision_id,actions,session=row["job_id"])
    accepted, body = verified_execution(ledger,principal,row["execution_id"],row["current_attempt"],actions)
    # Compare the actual quote in the admitted document, not the threshold,
    # a later market price, or an editable copy from the watch.
    quote = db.executions.has_proof(
        json.dumps(body["evidence_ids"]), row["current_attempt"], row["ticker"],
        row["reference_price"],
    )
    if (not quote or row["target_price"]!=round(row["reference_price"]*(1+row["surge_percent"]/100),4)
            or set(map(digest,accepted)) != set(map(digest,proof))
            or any(s.get("target")!="mandate/"+row["source_mandate_id"]
                   or s.get("agreement")!=row["scope_key"] for s in proof)):
        raise Invalid(UNAVAILABLE)
    if target is not None:
        from .agreement_targets import mandates
        parent = next(mandates(ledger.registry,principal,row["source_mandate_id"]),None)
        if (not parent or parent.reference_id is not None or not parent.current
                or parent.state!="tracking" or parent.scope_key!=row["scope_key"]
                or parent.revision!=row["source_revision"] or parent.scope!=target.scope
                or row["mandate_id"]!=target.id or row["status"] not in ("armed","triggered")
                or row["window_end"]<=store.mandates.repo.clock()):
            raise Invalid(UNAVAILABLE)
    if chat is not None:
        from .history import remember
        remember(ledger,principal,chat,"execution",row["execution_id"],row["current_attempt"],body,proof)
    return proof


def baseline(store, target):
    if target.reference_id is None:
        return []
    return reference(store,target.principal,target.reference_id,target.actions,target=target)


def check_history(ledger,principal,execution_id,actions):
    """Do not grant old observations the benefit of a binding made after the fact."""
    row = ledger.store.repositories.watches.source_decision(execution_id, principal)
    if row:
        original = ledger.check(principal,"decision",row[0],actions)
        recorded = {r["proof"] for r in ledger.rows(principal,"execution",execution_id)
                    if r["formula"]=="t_trade.reference_price" and r["role"]=="calculation"}
        if recorded != set(map(digest,original)):
            raise Invalid(UNAVAILABLE)


def references(registry, target, cid):
    # Impact must also show a disabled source, even when it cannot be read.
    if target.reference_id is None:
        return []
    rows = registry.store.repositories.evidence.used_upstreams(target.principal, target.id, cid)
    return [{"key":"t_trade.reference_price","role":"reference","required":True,"upstream":r[0]}
            for r in rows]


def filter_watch(store, principal, watch, actions, *, chat=None):
    if not watch:
        return False
    try:
        reference(store,principal,watch.get("source_decision_id"),actions,chat=chat)
    except Invalid:
        watch.update(reference_price=None,target_price=None,source_status="unavailable")
        return False
    return True


def filter_view(store, principal, view, actions, chat):
    info = view.get("t_trade") or {}
    for watch in info.get("watches",()):
        filter_watch(store,principal,watch,actions,chat=chat)
    if info.get("kind")!="t_watch" or filter_watch(store,principal,info.get("watch"),actions,chat=chat):
        return
    # The very same price also used to be interpolated into the stored goal.
    revision = view["revision"]
    revision["goal"] = "低吸后做T观察（参考价当前不可用）"
    revision["basis"]["t_trade"].update(reference_price=None,target_price=None)
    for policy in (revision["contact_policy"],view["effective_rule"]):
        policy.get("condition",{}).pop("threshold",None)
    view.update(contact_rule_description="低吸参考价当前不可用",rule_read_only=True)
