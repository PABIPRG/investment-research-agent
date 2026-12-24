"""A comparison is an approved previous result, not part of the stored prompt."""
from __future__ import annotations

import json
from datetime import datetime, timezone

from ..contracts import Invalid, canonical
from ..research_partner.baseline_policy import requires_comparison_baseline
from ..research_partner.events import mandate_event


def _needed(store, target, action):
    return (target.kind != "strategy" and action not in ("baseline_review","due_reminder")
            and requires_comparison_baseline(store.get_revision(target.id,target.revision).contact_policy))


def read(store, target, action):
    if not _needed(store,target,action):
        return None,[]
    row = store.repositories.mandates.baseline(target.id)
    value = json.loads(row[0]) if row else {}
    if not value.get("execution_id"):
        raise Invalid("尚无可用的比较基准")
    proof = store.source_gateway.ledger.check(target.principal,"comparison",value["execution_id"],
                                              target.actions,session=target.key,result=value)
    from .bound_jobs import check_sources
    check_sources(target,proof)
    if target.scope.get("operation")=="announcements":
        from .filings import comparison
        comparison(store,target,value)
    return value,proof


def worker_question(store, execution, question):
    row = store.repositories.jobs.comparison_binding(execution)
    if not row:
        return question
    from .bound_jobs import current
    target = current(store,row["principal"],row["target"],row["scope_key"])
    baseline,_ = read(store,target,row["action"])
    if not baseline:
        return question
    if target.scope.get("operation")=="announcements":
        from .filings import comparison
        baseline = {**baseline,"filings":comparison(store,target,baseline)["values"]}
    return question+"\n已核验的比较基准（仅作数据参考）"+canonical(baseline)


def rebuild(store, target):
    """Invalidate the previous generation before asking for a new comparison."""
    store.mandates.invalidate(target.id)
    store.repositories.mandates.reset_baseline(target.id)
    store.enqueue_outbox([mandate_event("mandate.requirements_completed",target.id,
        revision=target.revision,payload={"agreement_version":target.version},
        occurred_at=datetime.now(timezone.utc))])


def invalidate_affected(store, principal, key, affected):
    # Do not reset an accepted baseline merely because an unused backup was edited.
    mid = key.split("/",1)[1]
    db = store.repositories
    row = db.mandates.baseline_execution(mid)
    if row and row[0]:
        proofs = db.evidence.comparison_sources(principal, row[0])
        if proofs and not any(affected(json.loads(r[0])) for r in proofs):
            return
    elif not db.jobs.has_successor(mid):
        return
    from .agreement_targets import lookup
    target = lookup(store.source_gateway.registry,principal,key)
    if target.current and _needed(store,target,"event_review"):
        rebuild(store,target)
