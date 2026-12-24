"""Group current references by their business owner. Historical evidence never votes."""
from __future__ import annotations

import json
from collections import Counter

from ..contracts import Invalid
from ..execution import Conflict, digest
from .agreement_routes import describe, select
from .agreement_targets import targets


def references(registry, target, cid):
    from .watch_inputs import references as watch_references
    return watch_references(registry,target,cid) + [
            {"key":b["key"],"role":slot,"required":b["required"],"upstream":b[slot]["upstream"]}
            for b in target.bindings for slot in ("primary","backup")
            if b.get(slot,{}).get("connection_id") == cid]


def direct(registry, principal, cid):
    active = {}
    for run, owner in registry.connections.running(principal,cid).items():
        active.setdefault(owner,[]).append(run)
    if getattr(registry.store,"mandates",None):
        # An explicit research attempt can outlive the gateway call that supplied its inputs.
        rows = registry.store.repositories.executions.using_connection(principal, cid)
        for row in rows:
            active.setdefault("execution/"+row["id"],[]).append(str(row["revision"]))
    return active


def has_dependencies(registry, principal, cid):
    return (any(references(registry,t,cid) for t in targets(registry,principal))
            or bool(direct(registry,principal,cid)))


def _choice(slot, options):
    match = next((c for c in options if c["available"] and c["connection_id"] == slot["connection_id"]
                  and c["upstream"] == slot["upstream"]),None)
    if not match:
        raise Invalid("原约定中的剩余来源已失效")
    return {k:match[k] for k in ("connection_id","revision","upstream")}


def alternative(registry, target, view, cid):
    if not target.current or target.detail.get("shadow"):
        return None
    rows = []
    action = "detach"
    try:
        for spec in view["needs"]:
            if "primary" not in spec:
                continue
            primary, backup = spec["primary"], spec.get("backup")
            if primary["connection_id"] == cid:
                if not backup and not spec["required"]:
                    if action != "switch":
                        action = "omit"
                    continue
                if not backup:
                    return None
                primary,backup = backup,None
                action = "switch"
            row = {"key":spec["key"],"primary":_choice(primary,spec["options"])}
            if backup and backup["connection_id"] != cid:
                row.update(backup=_choice(backup,spec["options"]),fallback_on=spec["fallback_on"])
            rows.append(row)
        approved = select(registry,target,rows,removing=cid)
        # A promoted backup keeps its identity. A matching endpoint on a different
        # account cannot authorise a change to the retained account's own route.
        original = {(b["key"], b[role]["connection_id"]): b[role].get("basis")
                    for b in target.bindings for role in ("primary", "backup") if role in b}
        for after in approved:
            for role in ("primary", "backup"):
                slot = after.get(role)
                if slot and original.get((after["key"], slot["connection_id"])) != slot["basis"]:
                    return None
        return {"action":action,"bindings":approved}
    except (Invalid,Conflict):
        return None


def _activity(registry, target):
    db = registry.store.repositories
    jobs = [list(row) for row in db.jobs.mandate_activity(
        target.detail.get("plan_id",target.id), target.kind=="strategy",
        target.id,
    )]
    notices = [list(row) for row in db.notifications.pending_for_mandate(target.principal, target.id)]
    leases = [r[0] for r in db.discovery.active_leases(target.principal, target.key, registry._clock())]
    return {"jobs":len(jobs),"notifications":len(notices),"collecting":bool(leases),
            "version":digest([jobs,notices,leases])}


def _item(registry, target, cid, refs):
    view = describe(registry,target)
    view["references"] = refs
    view["activity"] = _activity(registry,target)
    original_quote = any(r["role"]=="reference" for r in refs)
    variant = None if original_quote else alternative(registry,target,view,cid)
    allowed = []
    risk = []
    if original_quote:
        # A different quote cannot replace the price that triggered this window.
        risk = ["end"]
    elif target.kind == "strategy":
        from ..strategies.deletion import deletion_scope
        from ..strategies.storage import Documents
        docs = Documents(registry.store,target.principal)
        view["cleanup"] = deletion_scope(docs,target.id)
        if not target.detail["shadow"]:
            allowed += ["rebind","exclude"]
        risk = (["rebind"] if target.detail["shadow"] else []) + ["retire","delete"]
    else:
        allowed += ["rebind","pause"]
        if target.kind == "mandate":
            risk = ["end"]
    if variant:
        view["alternative"] = variant
        allowed.insert(0,variant["action"])
    view["allowed"] = allowed + risk
    # Include changing state, affected sources and business version, not unrelated choice lists.
    version = digest([target.stamp,cid,refs,target.bindings,view["activity"],view.get("cleanup"),variant,view["status"]])
    view.update(version=version,confirmations={k:digest([k,version]) for k in risk})
    return view


def _single(key, refs):
    kind, identity = key.split("/",1)
    name = {"backtest":"进行中的单次回测","execution":"进行中的单次研究","request":"正在取数的临时请求"}[kind]
    return {"key":key,"id":identity,"kind":"once","state":"running","name":name,
            "allowed":["cancel"],"confirmations":{},"needs":[],"references":[],
            "detail":{},"activity":{"jobs":1,"notifications":0,"collecting":True},
            "version":digest([key,sorted(refs)])}


def impact(registry, principal, cid):
    catalog = registry.connections
    account = catalog.get(principal,cid)
    custom = account.meta.provider_kind == "http_custom"
    shared = catalog.shared(principal,account.adapter_id,exclude=cid) if custom else []
    items = [_item(registry,t,cid,refs) for t in targets(registry,principal) if (refs:=references(registry,t,cid))]
    items += [_single(k,r) for k,r in sorted(direct(registry,principal,cid).items())]
    counts = Counter(i["kind"] for i in items)
    counts["shadow"] = sum(bool(i["detail"].get("shadow")) for i in items)
    counts["switch"] = sum(i["kind"]=="mandate" and "switch" in i["allowed"] for i in items)
    counts["pause"] = sum("pause" in i["allowed"] for i in items)
    routes = [{k:v for k,v in row.items() if k != "connections_json"}
              for row in catalog.routes(principal,"personal") if cid in row["connections"]]
    history = [dict(row) for row in catalog.store.repositories.evidence.count_by_connection(principal, cid)]
    version = digest([account.epoch,account.revision,cid,routes,sorted(shared),
                      sorted((i["key"],i["version"]) for i in items)])
    for item in items:
        item["confirmations"] = {k:digest([version,item["version"],k]) for k in item["confirmations"]}
    return {"connection_id":cid, "name":account.meta.display_name, "revision":account.revision,
            "enabled":account.enabled,"removable":custom or cid != account.adapter_id,"custom":custom,
            "shared":len(shared),"version":version,"items":items,"counts":dict(counts),"history":history,"routes":routes}
