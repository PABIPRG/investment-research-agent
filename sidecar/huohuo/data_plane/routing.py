"""Resolve a finite plan once. Re-check that exact route, never today's defaults, on use."""
from __future__ import annotations

from dataclasses import dataclass

from ..contracts import Invalid
from .contracts import SUPPORTED_PROVIDER_KINDS, DataRequest, ProviderUnavailableError
from .policy import SCOPE_VERSION, Connection, markets_for, upstreams


@dataclass(frozen=True)
class Route:
    account: Connection
    upstream: str
    upstream_revision: int
    direct_revision: int

    def provenance(self, req, execution_id):
        c = self.account
        return {
            "execution_id": execution_id, "connection_id": c.connection_id, "profile": c.profile,
            "epoch": c.epoch,
            "adapter_id": c.adapter_id, "revision": c.revision, "credential_revision": c.credential_revision,
            "scope_revision": c.scope_revision, "policy_version": SCOPE_VERSION,
            "upstream": self.upstream, "upstream_revision": self.upstream_revision,
            "direct_revision": self.direct_revision, "market": req.market, "capability": req.capability,
            "asset_class": req.asset_class, "adjustment": req.adjustment,
            "start_date": req.start_date, "end_date": req.end_date,
            "actions": list(req.actions), "required_fields": list(req.required_fields),
        }


def _direct(catalog, account, upstream):
    # The existing public CNINFO switch also controls its AKShare alias.
    # A separate account never borrows the credentials/rights of this switch.
    if upstream == "cninfo" and account.adapter_id == "akshare" and account.profile == "personal":
        direct = catalog.get(account.principal, "cninfo")
        return direct.enabled, direct.revision
    return True, 0


def plan(registry, request: DataRequest, *, binding=False, candidate_id=None):
    catalog = registry.connections
    principal, profile = request.principal, request.profile
    routes, reasons = [], {}
    with registry.store.read_snapshot():
        ids, mode = request.connection_ids, "only"
        if ids:
            accounts = []
            for cid in dict.fromkeys(ids):
                try:
                    accounts.append(catalog.get(principal, cid, profile))
                except Invalid:
                    reasons[cid] = "removed"
        else:
            accounts = catalog.accounts(principal, profile)
            pref = next((p for p in catalog.routes(principal, profile) if
                         (p["market"],p["capability"]) == (request.market,request.capability)), {})
            ids, mode = pref.get("connections", []), pref.get("mode", "auto")
        if mode == "only":
            accounts = [c for c in accounts if c.connection_id in ids]
        # A permission preview narrows the eligible accounts before upstream
        # deduplication. It must not override a saved "only" preference.
        if candidate_id is not None:
            accounts = [c for c in accounts if c.connection_id == candidate_id]
        if ids:
            accounts.sort(key=lambda c: ids.index(c.connection_id) if c.connection_id in ids else len(ids))
        for c in accounts:
            meta, cid = c.meta, c.connection_id
            if (meta.provider_kind not in SUPPORTED_PROVIDER_KINDS
                    or registry.get_provider(c.adapter_id, principal) is None
                    or request.capability not in meta.capabilities or request.asset_class not in meta.asset_classes
                    or (request.capability in ("daily_ohlcv","index_daily") and request.adjustment not in meta.adjustments)
                    or (request.requires_volume_verified and not meta.supports_volume_verified)):
                continue
            for source in upstreams(c.adapter_id, request.capability, request.asset_class):
                if request.market not in markets_for(c.adapter_id, request.capability, source):
                    continue
                # The normalized income statement and the original mainland
                # financial summary have different schemas. Never substitute one.
                if (request.market == "CN" and request.capability == "financial_summary"
                        and source == "eastmoney" and request.upstream != "eastmoney"):
                    continue
                if request.allowed_upstreams and source not in request.allowed_upstreams:
                    continue
                if request.upstream and source != request.upstream:
                    continue
                on, version = catalog.upstream_state(principal, profile, source)
                direct, direct_rev = _direct(catalog, c, source)
                if not on or not direct:
                    reasons[cid] = "upstream_disabled"
                    continue
                result = c.decide(request, source, registry._clock(), binding=binding)
                if result != "allow":
                    if result not in ("disabled","unconfigured") or ids:
                        reasons[cid] = result
                    continue
                if source == "cninfo" and any(r.upstream == source and
                        r.account.adapter_id != c.adapter_id for r in routes):
                    continue
                routes.append(Route(c, source, version, direct_rev))
    return tuple(routes), reasons


def changed():
    return ProviderUnavailableError("来源、授权或执行状态已改变，本次结果已丢弃", code="SOURCE_CHANGED", retryable=False)


def validate(registry, request, route, *, binding=False):
    catalog = registry.connections
    try:
        with registry.store.read_snapshot():
            current = catalog.get(request.principal, route.account.connection_id, request.profile)
            if (current.revision != route.account.revision or current.adapter_id != route.account.adapter_id
                    or current.credential_revision != route.account.credential_revision
                    or current.scope_revision != route.account.scope_revision
                    or catalog.upstream_state(request.principal, request.profile, route.upstream)
                    != (True, route.upstream_revision)
                    or _direct(catalog, current, route.upstream) != (True, route.direct_revision)):
                raise changed()
            decision = current.decide(request, route.upstream, registry._clock(), binding=binding)
            if decision == "range_exceeded":
                raise ProviderUnavailableError("查询区间未明确或超出连接允许范围",code="RANGE_EXCEEDED",retryable=False)
            if decision != "allow":
                raise changed()
    except Invalid:
        raise changed() from None


def recheck(registry, principal, source, actions, *, profile="personal", recipient="", fields=None):
    """Caller supplies the current owner, destination and action. Never accept them from an artifact."""
    try:
        if (source["profile"] != profile or source["policy_version"] != SCOPE_VERSION
                or source.get("epoch", "") != registry.epoch):
            raise changed()
        c = registry.connections.get(principal, source["connection_id"], profile)
        if (c.revision, c.adapter_id, c.scope_revision, c.credential_revision) != (
                source["revision"], source["adapter_id"], source["scope_revision"], source["credential_revision"]):
            raise changed()
        req = DataRequest(source["capability"], principal=principal, profile=profile, market=source["market"],
                          asset_class=source["asset_class"], adjustment=source["adjustment"],
                          start_date=source["start_date"], end_date=source["end_date"], actions=tuple(actions),
                          required_fields=tuple(source["required_fields"] if fields is None else fields),
                          recipient=recipient)
        validate(registry, req, Route(c,source["upstream"],source["upstream_revision"],source["direct_revision"]))
    except (Invalid, KeyError, TypeError, ValueError):
        raise changed() from None
