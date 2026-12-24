"""Member changes join the source transaction. The plan itself still belongs to mandates."""
from __future__ import annotations

import json

from ..execution import Conflict
from .recovery import changed


def revise_plan(service, principal, current, payload):
    """End removed memberships, then carry only unstarted work across a member-only edit."""
    registry = service.store.source_gateway.registry
    db = service.store.repositories
    keep = set(payload["strategy_ids"])
    for sid in set(current["strategy_ids"]) - keep:
        # The strategy may already have been deleted in this transaction. Do
        # not require its definition, or restore an old grant on re-enrolment.
        row = db.agreements.latest(principal, "strategy/"+sid)
        if row and json.loads(row["bindings"]):
            db.agreements.append(
                principal=principal,
                target=row["target"],
                version=row["version"]+1,
                business_key=row["business_key"],
                epoch=registry.epoch,
                bindings="[]",
                operation_id=f'plan:{current["mandate_id"]}:{current["revision"]+1}',
                created_at=registry._now_iso(),
            )
            changed(service.store)
    if (not current["enabled"] or not payload["enabled"] or "backtest" not in payload["actions"]
            or any(payload[k]!=current[k] for k in ("daily_time","lookback_days","retest_days"))):
        return []
    rows = db.jobs.plan_checkpoint(current["mandate_id"], current["revision"], principal)
    day = service.today().isoformat()
    return [(action,data) for row in rows if (data:=json.loads(row[0])).get("strategy_id") in keep
            and data.get("day")==day and (action:=row[1].split(".")[1]) in payload["actions"]]


def queue_verification(service, principal, plan, action, data):
    # Use the normal daily key, including the agreement version. A scheduled
    # event arriving after a revalidation must not create a second run.
    return service.tasks.enqueue(principal,plan,action,
        f'{data["day"]}:{data["strategy_id"]}:{action}',data)


def revoke_member(store, target):
    db = store.repositories
    ids = [row[0] for row in db.jobs.member_executions(target.principal, target.key)]
    for eid in ids:
        store.mandates.repo.cancel_job(target.principal,eid)
        db.strategies.cancel_for_source(eid)


def change_members(registry, principal, commands, op):
    if not commands:
        return
    from ..strategies.storage import Documents
    from ..strategies.deletion import delete_strategy, retire_strategy
    from ..strategies.schedule import DEFAULT
    from ..strategies.legacy.runtime import runtime
    from ..research_partner.strategy_plans import apply, read
    service = registry.store.strategies
    docs = Documents(registry.store,principal)
    remove = set()
    with runtime(service.clock):
        plan = read(service,principal)
        for target, receipt in commands:
            sid, action = target.id, receipt["action"]
            if sid not in plan["strategy_ids"]:
                raise Conflict("计划成员已经变化")
            if action in ("exclude","retire","delete"):
                remove.add(sid)
            if action == "retire":
                retire_strategy(docs,service.owned(docs,sid),registry._now_iso())
            elif action == "delete":
                receipt["deleted"] = delete_strategy(service,docs,sid,registry._now_iso())
        if remove:
            payload = {k:plan[k] for k in DEFAULT}
            payload["strategy_ids"] = [k for k in plan["strategy_ids"] if k not in remove]
            payload["enabled"] = bool(payload["strategy_ids"] and plan["enabled"])
            plan = apply(service,principal,payload,default_enrollment=False)
        for target, receipt in commands:
            if (target.id not in remove and plan["enabled"] and "backtest" in plan["actions"]
                    and target.detail.get("can_revalidate",True)):
                day = service.today().isoformat()
                receipt["revalidation"] = queue_verification(service,principal,plan,"backtest",
                    {"day":day,"strategy_id":target.id,"revalidate":True})
