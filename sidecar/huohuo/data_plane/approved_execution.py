"""Freeze routes for one run. Every provider call, page and response checks that run again."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace

from ..contracts import Invalid
from ..execution import Conflict
from .agreement_routes import exact
from .agreement_targets import lookup, request
from .contracts import ProviderUnavailableError
from .routing import changed, validate


class Guard:
    def __init__(self, registry, target):
        self.registry, self.target = registry, target
        self.entries = {}
        if not target.current or target.state != "tracking":
            raise changed()
        for spec in target.bindings:
            req = request(target.principal,spec,target.actions)
            primary, _ = exact(registry,req,spec["primary"])
            routes = [primary] if primary else []
            if "backup" in spec and (primary or "inactive" in spec["fallback_on"]):
                backup, _ = exact(registry,req,spec["backup"])
                if backup:
                    routes.append(backup)
            if not routes and spec["required"]:
                raise changed()
            self.entries[spec["key"]] = (spec, req, routes)

    def check(self):
        with self.registry.store.read_snapshot():
            try:
                actual = lookup(self.registry,self.target.principal,self.target.key)
                if self.target.reference_id is not None:
                    from .watch_inputs import baseline
                    if self.target.reference_id != actual.reference_id:
                        raise changed()
                    baseline(self.registry.store,actual)
            except (Conflict,Invalid):
                raise changed() from None
            if actual.scope_key != self.target.scope_key or not actual.current:
                raise changed()
            for spec, req, routes in self.entries.values():
                if spec["required"]:
                    validate(self.registry,req,routes[0],binding=True)

    def resolve(self, req):
        key = "/".join((req.market,req.capability,req.asset_class,req.adjustment))
        if req.principal != self.target.principal or req.profile != "personal" or key not in self.entries:
            raise ProviderUnavailableError("未约定这项资料来源",code="NOT_BOUND",retryable=False)
        spec, _, routes = self.entries[key]
        selected = []
        for route in routes:
            try:
                validate(self.registry,req,route)
            except ProviderUnavailableError:
                if not selected:
                    raise
                continue
            selected.append(route)
        if not selected:
            raise ProviderUnavailableError("约定来源不可用",code="NOT_BOUND",retryable=False)
        return replace(req, connection_ids=tuple(r.account.connection_id for r in selected),
                       allowed_upstreams=tuple(r.upstream for r in selected),
                       fallback_on=tuple(spec["fallback_on"])), tuple(selected)


@contextmanager
def execution(gateway, target, **kwargs):
    with gateway.registry.store.read_snapshot():
        guard = Guard(gateway.registry,target)
    with gateway.execution(actions=target.actions,**kwargs) as run:
        run.approved = guard
        run.check()
        yield run
