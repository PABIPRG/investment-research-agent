"""Compile a complete, typed set of owner commands before changing any business state."""
from __future__ import annotations

from collections import Counter

from ..contracts import Invalid, canonical
from ..execution import Conflict
from .agreement_routes import select
from .agreement_targets import lookup
from .source_impact import impact


def preview(registry, principal, request):
    required = {"operation","connection_id","expected_revision","impact_version","choices"}
    if (set(request)-{"delete_definition"} != required or not isinstance(request["choices"],list)
            or type(request["expected_revision"]) is not int or type(request.get("delete_definition",False)) is not bool):
        raise Invalid("请核对待移除连接和处理清单")
    cid = request["connection_id"]
    try:
        current = impact(registry,principal,cid)
    except Invalid:
        raise Conflict("连接已经改变，请重新查看") from None
    if not current["removable"]:
        raise Invalid("内置连接可以停用，不能移除")
    if current["revision"] != request["expected_revision"] or current["version"] != request["impact_version"]:
        raise Conflict("当前依赖、权限或任务状态已改变，请刷新清单")
    delete_definition = request.get("delete_definition",False)
    if delete_definition and (not current["custom"] or current["shared"]):
        raise Invalid("不能删除内置或其他账户仍在使用的定义")
    pending = {t["key"]:t for t in current["items"]}
    items = []
    for choice in request["choices"]:
        if not isinstance(choice,dict) or not isinstance(choice.get("target"),str):
            raise Invalid("请逐项选择处理方式")
        row = pending.pop(choice["target"],None)
        action = choice.get("action")
        if not row or action not in row["allowed"]:
            raise Invalid("无法对该项执行所选操作，请检查重复项或模拟影响")
        if row["version"] != choice.get("version"):
            raise Conflict("任务已经变化，请重新核对")
        keys = {"target","action","version"}
        if action in row["confirmations"]:
            keys.add("ack")
            if choice.get("ack") != row["confirmations"][action]:
                raise Invalid("请逐项查看影响并确认换源暂停、结束、停止跟踪或删除")
        bindings = []
        if action == "rebind":
            keys.add("bindings")
            target = lookup(registry,principal,row["key"])
            bindings = select(registry,target,choice.get("bindings"),removing=cid)
        elif action in ("switch","detach","omit"):
            bindings = row["alternative"]["bindings"]
        if set(choice) != keys:
            raise Invalid("请核对选择和单项确认")
        items.append({"target":row["key"],"version":row["version"],"kind":row["kind"],"name":row["name"],
                      "action":action,"state":row["state"],"references":row["references"],
                      "activity":row["activity"],"detail":row["detail"],"bindings":bindings,
                      **({"cleanup":row["cleanup"]} if action=="delete" else {})})
    if pending:
        raise Invalid(f"还有 {len(pending)} 项未选择处理方式")
    return {"operation":"remove","connection_id":cid,"revision":current["revision"],
            "name":current["name"],"items":items,"routes":current["routes"],"version":current["version"],
            "counts":dict(Counter(i["action"] for i in items)),"delete_definition":delete_definition,
            "custom":current["custom"],"shared":current["shared"]}

def _cancel_once(registry, principal, key):
    store = registry.store
    kind, identity = key.split("/",1)
    if kind == "execution":
        store.mandates.repo.cancel_job(principal,identity)
    elif kind == "backtest":
        store.repositories.strategies.cancel_for_removal(identity, principal)
    # For a short-lived fetch, revoking the connection below is the cancellation
    # fence. Never cancel the transport before the local transaction can commit.


def _mandate(store, target, action, op):
    from ..research_partner.commands import MandateStatusRequest
    if action not in ("end","pause") or (action=="pause" and target.state=="paused"):
        return
    core = store.mandates
    if target.reference_id is not None and action=="end":
        core.t_trade.end_for_source(target.principal,target.id)
        return
    change = core.service.pause if action == "pause" else core.service.end
    change(core.context(target.principal),target.id,MandateStatusRequest(
        expected_revision=target.revision,idempotency_key=op+":"+target.id))


def _preferences(registry, principal, plan):
    cid = plan["connection_id"]
    for route in plan["routes"]:
        ids = [i for i in route["connections"] if i != cid]
        registry.connections._route(principal,"personal",{
            "connections":ids,"mode":route["mode"] if ids else "auto","market":route["market"],
            "capability":route["capability"],"expected_revision":route["revision"]})


def _remove_account(registry, principal, plan):
    catalog = registry.connections
    cid = plan["connection_id"]
    account = catalog.get(principal,cid)
    if account.revision != plan["revision"] or catalog.dependencies(principal,cid,"personal"):
        raise Conflict("连接或取数偏好发生变化")
    keep = plan["custom"] and not plan["delete_definition"]
    catalog.store.repositories.sources.remove_credentials(principal, cid)
    if keep and account.adapter_id == cid:
        catalog.store.repositories.sources.reset_definition(principal, cid)
    else:
        catalog.store.repositories.sources.delete_provider(principal, cid)
    catalog.bump(principal,cid,removed=True,credentials=True)
    if plan["delete_definition"] and account.adapter_id != cid:
        registry.delete_custom_provider(principal,account.adapter_id)
    # Current providers keep credentials solely in the same local SQLite row.
    return {"connection_id":cid,"removed":True,"revision":account.revision+1,
            "definition_kept":keep,"credentials":"local_removed"}


def apply(registry, principal, plan, op):
    from .agreements import save
    from .agreement_targets import targets
    from .source_impact import references
    from .strategy_members import change_members
    items, members = [], []
    for choice in plan["items"]:
        action, key = choice["action"], choice["target"]
        if choice["kind"] == "once":
            _cancel_once(registry,principal,key)
            items.append({"target":key,"name":choice["name"],"action":action})
            continue
        target = lookup(registry,principal,key)
        if target.kind != "strategy":
            _mandate(registry.store,target,action,op)
        receipt = save(registry,target,choice["bindings"],op)
        receipt["action"] = action
        if target.kind == "strategy":
            members.append((target,receipt))
        items.append(receipt)
    change_members(registry,principal,members,op)
    cid = plan["connection_id"]
    if any(references(registry,t,cid) for t in targets(registry,principal)):
        raise Conflict("仍有任务使用该连接，请重新核对")
    _preferences(registry,principal,plan)
    return {**_remove_account(registry,principal,plan),"items":items,"preferences":len(plan["routes"])}
