"""The same eligibility check is used by preview, commit and each new execution."""
from __future__ import annotations

from dataclasses import replace

from ..contracts import Invalid
from ..execution import Conflict, digest
from .agreement_targets import FALLBACK, request
from .policy import upstreams
from .routing import plan


def exact(registry, req, selection):
    routes, reasons = plan(registry, replace(req, connection_ids=(selection["connection_id"],),
                                             allowed_upstreams=(selection["upstream"],)), binding=True)
    if routes:
        route = routes[0]
        if "basis" in selection and selection["basis"] != basis(route):
            return None, "basis_changed"
        return route, ""
    return None, reasons.get(selection["connection_id"], "unsupported")


def basis(route):
    c = route.account
    return digest(["agreement-adapter-v1",c.adapter_id,c.meta.provider_kind,c.meta.endpoint_url,
                   c.endpoint_key,route.upstream])


def option(route):
    c = route.account
    return {"connection_id":c.connection_id, "upstream":route.upstream, "revision":c.revision,
            "scope_revision":c.scope_revision, "upstream_revision":route.upstream_revision,
            "direct_revision":route.direct_revision, "basis":basis(route), "name":c.meta.display_name}


def options(registry, target, spec):
    req = request(target.principal,spec,target.actions)
    catalog = registry.connections
    preferred = next((r for r in catalog.routes(target.principal,"personal")
                      if (r["market"],r["capability"]) == (req.market,req.capability)), {})
    ids = preferred.get("connections",[])
    result = []
    for c in catalog.accounts(target.principal):
        if req.capability not in c.meta.capabilities:
            continue
        for up in upstreams(c.adapter_id,req.capability,req.asset_class):
            choice = {"connection_id":c.connection_id,"revision":c.revision,"name":c.meta.display_name,"upstream":up}
            route, reason = exact(registry,req,choice)
            if reason == "unsupported":
                continue
            result.append({**choice, "available":bool(route), "reason":reason,
                           "preferred":c.connection_id in ids})
    return sorted(result, key=lambda item: (not item["available"],
                  ids.index(item["connection_id"]) if item["preferred"] else len(ids)))


def select(registry, target, bindings, *, removing=None):
    if not isinstance(bindings,list) or not target.needs:
        raise Invalid("当前任务缺少可核对的资料范围")
    selected = {}
    specs = {n["key"]:n for n in target.needs}
    for item in bindings:
        if (not isinstance(item,dict) or set(item) - {"key","primary","backup","fallback_on"}
                or not isinstance(key:=item.get("key"),str) or key not in specs or key in selected):
            raise Invalid("请按任务的实际用途选择来源")
        entry = selected[key] = {**specs[key]}
        reasons = item.get("fallback_on",[])
        if (not isinstance(reasons,list) or any(r not in FALLBACK for r in reasons)
                or len(set(reasons)) != len(reasons) or bool(reasons) != ("backup" in item)):
            raise Invalid("请为备用来源指定允许切换的原因")
        entry["fallback_on"] = sorted(reasons)
        for slot in ("primary","backup") if reasons else ("primary",):
            choice = item.get(slot)
            if (not isinstance(choice,dict) or set(choice) != {"connection_id","upstream","revision"}
                    or not all(isinstance(choice[k],str) for k in ("connection_id","upstream"))
                    or type(choice["revision"]) is not int or choice["connection_id"] == removing):
                raise Invalid("请选择来源、实际上游并核对版本")
            if slot == "backup" and choice["connection_id"] == item["primary"]["connection_id"]:
                raise Invalid("备用来源须使用另一连接")
            route, _ = exact(registry,request(target.principal,entry,target.actions),choice)
            if not route or route.account.revision != choice["revision"]:
                raise Conflict("所选连接或使用范围已变化，请重新选择")
            entry[slot] = option(route)
    if any(n["required"] and n["key"] not in selected for n in target.needs):
        raise Invalid("请为每项必需资料选择主用来源")
    return [selected[key] for key in specs if key in selected]


def status(registry, target):
    if target.reference_id is not None:
        from .watch_inputs import baseline
        try:
            baseline(registry.store,target)
        except Invalid:
            return "blocked"
    if not target.current:
        return "waiting_for_binding"
    for binding in target.bindings:
        if not binding["required"]:
            continue
        req = request(target.principal,binding,target.actions)
        primary, _ = exact(registry,req,binding["primary"])
        if primary is None and not ("inactive" in binding["fallback_on"] and
                                     exact(registry,req,binding["backup"])[0]):
            return "blocked"
    return "ready"


def describe(registry, target, *, choices=True):
    old = {r["key"]:r for r in target.bindings}
    needs = []
    for spec in target.needs:
        entry = {**spec, **old.get(spec["key"],{})}
        if choices:
            entry["options"] = options(registry,target,spec)
        needs.append(entry)
    view = {"key":target.key,"id":target.id,"name":target.name,"kind":target.kind,"state":target.state,
            "version":target.stamp, "revision":target.revision, "generation":target.generation,
            "agreement_version":target.version, "status":status(registry,target),"needs":needs,
            "actions":list(target.actions),"detail":target.detail}
    if target.kind == "strategy":
        from .source_recommend import issue
        info = issue(registry, target, view["status"], background=target.state == "tracking")
        if "recommendation" in info:
            view["recommendation"] = info.pop("recommendation")
        view["issue"] = info
    return view
