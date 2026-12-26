"""Owner-scoped previews and idempotent execution on the existing business database."""
from __future__ import annotations

import hmac
import uuid
from datetime import datetime, timezone

from ..contracts import Invalid, canonical, text
from ..execution import Conflict, digest
from ..research_partner.events import mandate_event
from .agreement_routes import describe, select
from .agreement_targets import FALLBACK, lookup, targets
from .recovery import changed
from .source_recommend import apply_grants, chat_grants, describe_grants, recommend


def fields(data, *keys):
    if not isinstance(data,dict) or set(data) != set(keys):
        raise Invalid("请核对处理方案字段")


def preview_bind(registry, principal, request):
    fields(request,"operation","target","version","bindings")
    target = lookup(registry,principal,request["target"])
    if request["version"] != target.stamp:
        raise Conflict("任务已经变化，请刷新后再确认")
    if target.reference_id is not None:
        from .watch_inputs import baseline
        baseline(registry.store,target)
    choices = select(registry,target,request["bindings"])
    if target.current and choices == target.bindings:
        raise Invalid("来源约定没有变化，无需重新确认")
    return {"operation":"bind","target":target.key,"name":target.name,"version":target.stamp,
            "state":target.state,"prior":target.bindings,"bindings":choices,"actions":list(target.actions),
            "revalidate":bool(target.kind=="strategy" and target.bindings and target.state=="tracking"
                              and target.detail.get("can_revalidate",True)),
            **({"requires_low_quote":True} if target.reference_id is not None else {}),
            **({"pause_simulation":target.detail} if target.detail.get("shadow") else {}),
            "agreement_version":target.version+1}


def preview_bind_many(registry, principal, request):
    fields(request, "operation", "items")
    if not isinstance(request["items"], list) or not 1 <= len(request["items"]) <= 100:
        raise Invalid("请选择要确认来源的策略")
    items, skipped = [], []
    seen = set()
    for raw in request["items"]:
        if not isinstance(raw, dict) or set(raw) != {"target", "version"}:
            raise Invalid("批量确认只接受策略和版本，推荐来源由程序核对")
        if not isinstance(raw["target"], str) or raw["target"] in seen:
            raise Invalid("同一策略不能重复确认")
        seen.add(raw["target"])
        target = lookup(registry, principal, raw["target"])
        if target.kind != "strategy":
            raise Invalid("批量确认只用于策略")
        if raw["version"] != target.stamp:
            raise Conflict("任务已经变化，请刷新后再确认")
        if target.current:
            skipped.append({"target": target.key, "name": target.name,
                            "reason": "已有来源约定，批量确认不会替换"})
            continue
        if target.state != "tracking" or target.detail.get("history_only"):
            skipped.append({"target": target.key, "name": target.name, "reason": "当前策略不参与后台来源恢复"})
            continue
        rec = recommend(registry, target)
        if not rec["ready"]:
            skipped.append({"target": target.key, "name": target.name,
                            "reason": "缺少使用权限" if rec["reason"] == "missing_permission"
                            else "当前没有可用的行情或日历来源"})
            continue
        items.append({"target": target.key, "name": target.name, "version": target.stamp,
                      "state": target.state, "prior": target.bindings, "bindings": rec["bindings"],
                      "grants": rec["grants"], "grant_notes": describe_grants(rec["grants"]),
                      "actions": list(target.actions),
                      "revalidate": bool(target.bindings and target.state == "tracking"
                                         and target.detail.get("can_revalidate", True)),
                      "agreement_version": target.version + 1, "kind": target.kind,
                      "detail": target.detail,
                      "background": bool(target.detail.get("background_enabled")),
                      "enrolled": bool(target.detail.get("enrolled", True))})
    if not items:
        raise Invalid("当前没有可以确认的推荐来源")
    return {"operation": "bind_many", "name": "推荐资料源", "items": items, "skipped": skipped}


def preview_grant_chat(registry, principal, request):
    keys = ("operation", "connection_id", "market", "capability")
    fields(request, *keys, *(("upstream",) if "upstream" in request else ()))
    if "upstream" in request and not isinstance(request["upstream"], str):
        raise Invalid("请指定实际来源")
    grants = chat_grants(registry, principal, request["connection_id"],
                         request["market"], request["capability"], request.get("upstream"))
    account = registry.connections.get(principal, request["connection_id"])
    return {"operation": "grant_chat", "name": account.meta.display_name,
            "connection_id": account.connection_id, "market": request["market"],
            "capability": request["capability"], "grants": grants,
            "grant_notes": describe_grants(grants),
            "model_forwarding": True}


def save_recommendation(registry, target, item, op, *, revisions=None):
    """Recheck inside the writer lock, rolling back this item's grants on failure."""
    if target.current:
        raise Invalid("已有来源约定，推荐不会替换")
    with registry.store.transaction():
        changed_revisions = apply_grants(registry, target.principal, item["grants"], revisions=revisions)
        known = {**(revisions or {}), **changed_revisions}
        def ref(route):
            cid = route["connection_id"]
            return {"connection_id": cid, "upstream": route["upstream"],
                    "revision": known.get(cid, route["revision"])}
        chosen = []
        for binding in item["bindings"]:
            row = {"key": binding["key"], "primary": ref(binding["primary"])}
            if binding.get("backup"):
                row.update(backup=ref(binding["backup"]), fallback_on=binding["fallback_on"])
            chosen.append(row)
        saved = save(registry, target, select(registry, target, chosen), op)
    if revisions is not None:
        revisions.update(changed_revisions)
    return saved


def save(registry, target, bindings, op):
    """Caller holds the writer lock, including revocation of old execution and delivery rights."""
    store = registry.store
    db = store.repositories
    db.agreements.append(
        principal=target.principal,
        target=target.key,
        version=target.version+1,
        business_key=target.business_key,
        epoch=registry.epoch,
        bindings=canonical(bindings),
        operation_id=op,
        created_at=registry._now_iso(),
    )
    db.discovery.discard_target_leases(target.principal, target.key)
    db.discovery.clear_recheck(target.principal, target.key)
    if target.kind == "strategy":
        from .strategy_members import revoke_member
        revoke_member(store,target)
        if bindings and target.detail["shadow"]:
            from ..strategies.storage import Documents
            from ..strategies.tracking import archive
            archive(Documents(store,target.principal),target.id,"来源约定已更换")
    else:
        core = store.mandates
        core.invalidate(target.id)
        db.notifications.cancel_for_agreement(registry._clock(), target.principal, target.id)
        if bindings and target.state == "tracking":
            db.mandates.reset_baseline(target.id)
            store.enqueue_outbox([mandate_event("mandate.requirements_completed",target.id,
                revision=target.revision,payload={"agreement_version":target.version+1},
                occurred_at=datetime.now(timezone.utc))])
    changed(store)
    return {"target":target.key,"name":target.name,"agreement_version":target.version+1,
            "action":"bind" if bindings else "unbind"}


def _plan(registry, principal, request):
    if request.get("operation") == "bind":
        return preview_bind(registry,principal,request)
    if request.get("operation") == "bind_many":
        return preview_bind_many(registry,principal,request)
    if request.get("operation") == "grant_chat":
        return preview_grant_chat(registry,principal,request)
    if request.get("operation") == "remove":
        from .source_removal import preview
        return preview(registry,principal,request)
    raise Invalid("尚未选择处理方式")


def _signature(registry, principal, session, token):
    secret = registry.store.repositories.agreements.signer()[0]
    return hmac.digest(secret,canonical(["sources-v1",principal,session,token]).encode(),"sha256").hex()


def _issue(registry, principal, session, request):
    plan = _plan(registry,principal,request)
    token = {"operation_id":"src_"+uuid.uuid4().hex, "request":request,
             "plan_digest":digest([registry.epoch,plan]), "expires_at":int(registry._clock())+300}
    token["signature"] = _signature(registry,principal,session,token)
    return {"plan":plan,"confirmation":token}


def _finish(registry, principal, session, confirmation, commit):
    fields(confirmation,"operation_id","request","plan_digest","expires_at","signature")
    token = dict(confirmation)
    signature = token.pop("signature")
    if (not isinstance(signature,str) or not signature.isascii()
            or not hmac.compare_digest(signature,_signature(registry,principal,session,token))):
        raise Conflict("确认内容或会话已变化，请重新预览")
    op = token["operation_id"]
    catalog = registry.connections
    body = {"request_id":op,"session":session,"plan_digest":token["plan_digest"]}
    prior = catalog.replay(principal,body,"agreements")
    if prior is not None:
        return prior
    if not commit:
        return {"status":"not_committed","operation_id":op}
    if registry._clock() >= token["expires_at"]:
        raise Conflict("方案已过期，请重新预览")
    plan = _plan(registry,principal,token["request"])
    if digest([registry.epoch,plan]) != token["plan_digest"]:
        raise Conflict("依赖或使用范围已变化，请重新预览")
    result = {"status":"committed","operation_id":op,"plan_digest":token["plan_digest"],
              "operation":plan["operation"]}
    if plan["operation"] == "bind":
        target = lookup(registry,principal,plan["target"])
        result["items"] = [save(registry,target,plan["bindings"],op)]
        if plan["revalidate"]:
            from .strategy_members import change_members
            change_members(registry,principal,[(target,result["items"][0])],op)
    elif plan["operation"] == "bind_many":
        items, members, failed = [], [], []
        # _plan has just been rechecked against the signed preview under this
        # writer lock. Carry forward only versions from successful savepoints.
        revisions = {}
        for item in plan["items"]:
            try:
                target = lookup(registry, principal, item["target"])
                saved = save_recommendation(registry, target, item, op, revisions=revisions)
                items.append(saved)
                if item["revalidate"]:
                    members.append((target, saved))
            except (Invalid, Conflict) as exc:
                failed.append({"target": item["target"], "name": item["name"], "reason": str(exc)})
        if members:
            from .strategy_members import change_members
            change_members(registry, principal, members, op)
        if not items:
            raise Conflict("推荐来源未能保存，请重新核对")
        result["items"] = items
        result["failed"] = failed
        result["skipped"] = plan.get("skipped") or []
    elif plan["operation"] == "grant_chat":
        apply_grants(registry, principal, plan["grants"])
        result["items"] = [{"target": plan["connection_id"], "name": plan["name"], "action": "grant_chat"}]
        result["grants"] = plan["grants"]
    else:
        from .source_removal import apply
        result.update(apply(registry,principal,plan,op))
    registry._audit(principal,"source_"+plan["operation"],None,1,canonical(result))
    return catalog.save_receipt(principal,body,"agreements",result)


def command(registry, principal, body, *, deliverables=None):
    if not isinstance(body,dict):
        raise Invalid("请核对资料源操作")
    action = body.get("action")
    store = registry.store
    with store.transaction() if action == "commit" else store.read_snapshot():
        if action == "inventory":
            fields(body,"action")
            return {"targets":[describe(registry,t) for t in targets(registry,principal)],
                    "fallback_reasons":list(FALLBACK)}
        if action == "impact":
            from .source_impact import impact
            fields(body,"action","connection_id")
            return impact(registry,principal,body["connection_id"])
        if action in ("revision", "revision_chat"):
            from .revisions import impact
            return impact(registry,principal,body,deliverables)
        session = text(body.get("session_id"),"会话",256)
        if action == "result" and "confirmation" not in body:
            fields(body,"action","session_id","operation_id","plan_digest")
            key = text(body["operation_id"],"操作编号",100)
            query = {"request_id":key,"session":session,"plan_digest":text(body["plan_digest"],"方案摘要",64)}
            return registry.connections.replay(principal,query,"agreements") or {
                "status":"not_committed","operation_id":key}
        if action == "preview":
            return _issue(registry,principal,session,{k:v for k,v in body.items() if k not in ("session_id","action")})
        if action in ("result","commit"):
            fields(body,"action","session_id","confirmation")
            return _finish(registry,principal,session,body["confirmation"],action=="commit")
        raise Invalid("请核对资料源操作")
