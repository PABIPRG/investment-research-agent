"""Public identity inputs. A directory hit says nothing about prices, booking or delivery."""
from __future__ import annotations

from dataclasses import replace

from ...contracts import Invalid
from ..contracts import DataRequest, DataResponse, ProviderMeta, ProviderUnavailableError
from ..policy import upstreams
from ..routing import plan, validate


class DirectoryProvider:
    meta = ProviderMeta(provider_id="directory",display_name="证券名录与联想",tier="L1",
                        capabilities=("security_directory","company_universe","sector_membership"),asset_classes=("a_share","etf","index","hk_stock"),
                        adjustments=("none",),default_priority=50,rate_limit_domain="directory",
                        rate_limit_per_sec=5,rate_limit_burst=10,
                        description="核对沪深、北交所和港股身份。目录命中不代表行情可用。")

    def fetch(self,request,config):
        from ...research_entities import security_search as search
        up = request.upstream
        if request.capability == "sector_membership":
            from .strategy import constituents
            return constituents(self,request)
        if request.capability == "company_universe" and up == "eastmoney":
            if not {"batch", "retain", "evidence"} <= set(request.actions):
                raise Invalid("基础清单须逐市场确认批量和留存范围")
            from ...industry_chain.universe_source import fetch_universe
            rows = fetch_universe(market=request.market)
            return DataResponse("directory","L1",request.capability,rows,
                                source_endpoint="eastmoney:industry_universe",raw_meta={"complete":True})
        if up == "tencent":
            rows = search.suggest(request.params["keyword"])
        elif up == "eastmoney":
            rows = search.load_fund_catalog()
        elif up == "mainland" and request.symbol:
            from .issuer_directory import domestic_listing
            rows = [domestic_listing(request.symbol)]
        elif up == "hkex" and request.symbol:
            rows = [search.hk_listing(request.symbol)]
        elif up == "mainland":
            board = request.params.get("board")
            rows = search.load_catalog(board) if board else search.load_catalog()
        elif up in ("bse","hkex") and request.market == up.upper():
            rows = search.load_exchange_catalog(request.market)
        else:
            raise Invalid("未登记的名录入口")
        meta = {}
        if request.symbol and up in ("mainland", "hkex"):
            from ...research_entities.security_identity import normalize
            matched = [r for r in rows if r.get("code") == request.symbol]
            rows = normalize(matched)
            if len(rows) != 1 or rows[0]["kind"] != "stock":
                raise Invalid("当前上市证券待核对")
            checked = matched[0].get("listing_checked_at") if up == "hkex" else request.requested_at
            if not isinstance(checked,(int,float)) or not checked <= request.requested_at + 1:
                raise Invalid("上市名录核实时间不符")
            meta = {"listing_checked_at":checked,"expires_at":checked + search.TTL}
        tier = "L1" if up in ("tencent","eastmoney") else "L0"
        return DataResponse("directory",tier,"security_directory",rows,
                            source_endpoint=up+":directory",asset_class=request.asset_class,symbol=request.symbol,
                            raw_meta=meta)


class DirectoryAccess:
    """Pin directory decisions before the first lookup and recheck before publishing a match."""
    def __init__(self, gateway, principal):
        self.gateway = gateway
        self.principal = principal
        self.inputs = {}
        self.blocked = {}
        for up in upstreams("directory","security_directory"):
            req = DataRequest("security_directory",principal=principal,connection_ids=("directory",),
                              actions=("directory","query","local"),allowed_upstreams=(up,),
                              market=up.upper() if up in ("bse","hkex") else "CN")
            routes,reasons = plan(gateway.registry,req)
            if routes:
                self.inputs[up] = (req,routes[0])
            elif (reason := reasons.get("directory")) in (
                    "upstream_disabled", "disabled", "expired", "not_started", "deny", "unknown", "fields"):
                self.blocked[up] = reason
        # A backup identity is usable only while its original connection is still permitted.
        self.backup = None
        if "mainland" in self.inputs and hasattr(gateway, "directory_root"):
            backup = DataRequest("issuer_directory", principal=principal, connection_ids=("cninfo",),
                                 allowed_upstreams=("cninfo",))
            routes, _ = plan(gateway.registry, backup)
            if routes:
                self.backup = (backup, routes[0])
        self.directory_version = (tuple((up,route.account.revision,route.upstream_revision)
                                        for up,(_,route) in self.inputs.items()), tuple(sorted(self.blocked.items())))
        self.version = (self.directory_version, (self.backup[1].account.revision, self.backup[1].upstream_revision)
                        if self.backup else None)

    def allows(self,up):
        return up in self.inputs

    def check(self):
        if self.backup:
            validate(self.gateway.registry, *self.backup)
        for req,route in self.inputs.values():
            validate(self.gateway.registry,req,route)

    def backup_listing(self, code):
        req, route = self.backup
        req = replace(req, symbol=code)
        validate(self.gateway.registry, req, route)
        with self.gateway.execution(budget=12) as run:
            result = run.fetch(req)
        validate(self.gateway.registry, req, route)
        return result.records

    def permitted(self, up, *extra):
        if up not in self.inputs:
            return False
        req, route = self.inputs[up]
        request = replace(req, actions=(*req.actions, *extra))
        return route.account.decide(request, up, self.gateway.registry._clock()) == "allow"

    def load(self,up,keyword="", *, board=None, extra=(), symbol=None):
        if up not in self.inputs:
            raise ProviderUnavailableError("名录已停用",code="SOURCE_DISABLED")
        req,route = self.inputs[up]
        validate(self.gateway.registry,req,route)
        # Directory hits supply only public identity, never permission to query quotes.
        # Keep this identical on the calling thread and in a catalog worker.
        params = {"board":board} if board else {"keyword":keyword} if keyword else {}
        req = replace(req, actions=(*req.actions, *extra), params=params, symbol=symbol)
        with self.gateway.execution(budget=38 if up in ("mainland","bse","hkex") else 15) as run:
            result = run.fetch(req)
        validate(self.gateway.registry,req,route)
        return result.records
