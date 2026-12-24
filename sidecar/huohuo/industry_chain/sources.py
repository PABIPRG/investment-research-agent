"""Whole-universe refresh is distinct from the independently confirmed seed package."""
from ..contracts import Invalid
from ..data_plane.contracts import DataRequest
from ..data_plane.evidence import SESSION_ACTIONS
from ..data_plane.history import gateway_for
from ..data_plane.routing import plan
from ..execution import digest


ACTIONS = ("query", "batch", "local", "retain", "evidence")


def requests_for(principal):
    return [DataRequest("company_universe", principal=principal, market=market, actions=ACTIONS,
                        connection_ids=("directory",), allowed_upstreams=("eastmoney",), fallback_on=())
            for market in ("CN", "BSE")]


def preview(gateway, principal):
    if not gateway:
        return None
    versions = []
    for request in requests_for(principal):
        routes, _ = plan(gateway.registry, request)
        if len(routes) != 1:
            raise Invalid("请在证券名录与联想中核对沪深、北交所产业链基础清单的查询、批量、留存和证据范围，以及东方财富开关。")
        versions.append(routes[0].provenance(request, "preview"))
    return digest(versions)


def refresh(run, principal, version):
    rows = []
    for request in requests_for(principal):
        if preview(run.gateway, principal) != version:
            raise Invalid("资料范围已改变，请重新预览")
        rows.extend(run.fetch(request).records)
    if not rows or len(rows) > 10000 or len({r["code"] for r in rows}) != len(rows):
        raise Invalid("基础清单不完整或含重复证券")
    return rows


def readable(repo, principal, document):
    gateway = gateway_for(repo)
    if not gateway:
        return document
    run = gateway.current if gateway.current and "session" in gateway.current.actions else None
    if document.get("universe"):
        try:
            proofs = gateway.ledger.check(principal, "universe", document.get("universe_id", ""),
                                          ("local", "retain", "evidence") + (SESSION_ACTIONS if run else ()),
                                          result=document["universe"])
        except Invalid:
            for name in ("universe","universe_source","universe_id"):
                document.pop(name, None)
        else:
            if run:
                run.sources.extend(proofs)
    # An older overlay may quote original report pages without a restorable session grant.
    if run:
        document.pop("companies", None)
        document.pop("inferred_links", None)
    return document
