"""按实际请求判定范围。开启连接、连接健康和使用许可分开处理。"""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any

from ..contracts import Invalid
from .contracts import CAPABILITIES, DataRequest, ProviderMeta
from .research_readers import FUNCTIONS

SCOPE_VERSION = 1
MARKETS = ("CN", "BSE", "HKEX")
ACTIONS = (
    "test", "verify", "query", "local", "compute", "directory", "scheduled", "batch",
    "backtest", "evidence", "retain", "derived", "model", "session", "report", "raw_export", "notify",
)
# Compatibility with the existing local, manually invoked mainland readers.
# No retention, automated collection, external recipient or commercial use is inferred.
PERSONAL = {key: "allow" for key in ("test", "verify", "query", "local", "compute")}
# Built-in public adapters that personal mode may use for basic reads.
# Paid tokens, custom HTTP and extra accounts stay on explicit grants.
PUBLIC_BUILTIN = frozenset(("cninfo", "baostock", "sina_tencent", "akshare", "directory"))
UPSTREAMS = tuple(dict.fromkeys(("cninfo", "baostock", "sina", "tencent", "eastmoney", "cls",
                                "tushare", "mainland", "bse", "hkex", "cnindex", *FUNCTIONS)))
ACTUAL = {
    "tushare_pro": "tushare", "sina_tencent": "sina",
    "cninfo": "cninfo", "baostock": "baostock",
}
AGGREGATE = {
    "intraday_ohlcv": ("sina",), "sector_membership": ("ths",),
    "research_table": tuple(FUNCTIONS), "hk_quote": ("sina",),
    "daily_ohlcv": ("sina", "eastmoney"),
    "index_daily": ("eastmoney",), "quote_snapshot": ("eastmoney",),
    "market_scan": ("eastmoney",),
    "news": ("eastmoney", "cls"), "announcements": ("cninfo",),
    "company_profile": ("cninfo",), "financial_summary": ("sina", "eastmoney"),
}
KEY = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.:-]{0,127}")
PROFILE = re.compile(r"personal|(?:studio|enterprise):[a-zA-Z0-9_-]{1,64}")


def upstreams(adapter: str, capability: str, asset_class: str = "a_share") -> tuple[str, ...]:
    if adapter == "sina_tencent" and capability in ("daily_ohlcv", "quote_snapshot"):
        return ("sina", "tencent")
    if adapter == "directory":
        if capability == "sector_membership":
            return ("cnindex",)
        if capability == "company_universe":
            return ("eastmoney",)
        return ("tencent","mainland","eastmoney","bse","hkex")
    if adapter == "akshare":
        if asset_class == "etf" and capability == "daily_ohlcv":
            return ("sina",)
        return AGGREGATE.get(capability, ())
    return (ACTUAL.get(adapter, adapter),)


def markets_for(adapter: str, cap: str, up: str) -> tuple[str, ...]:
    """One capability matrix for settings, probes, dispatch and evidence reuse."""
    if adapter == "directory":
        if cap == "company_universe":
            return ("CN", "BSE")
        return (up.upper(),) if up in ("bse", "hkex") else ("CN",)
    if adapter == "sina_tencent" and up == "tencent" and cap in ("daily_ohlcv", "quote_snapshot"):
        return ("BSE", "HKEX")
    if adapter == "cninfo" and cap == "issuer_directory":
        return ("CN", "HKEX")
    if (adapter == "cninfo" and cap == "announcements"
            or adapter == "akshare" and cap == "financial_summary" and up == "eastmoney"):
        return MARKETS
    if adapter == "akshare" and cap == "hk_quote":
        return ("HKEX",)
    return ("CN",)


def checked_scope(scope: Any) -> dict:
    if not isinstance(scope, dict) or set(scope) - {"rights", "max_days", "starts_at", "expires_at",
                                                    "rules", "recipients", "fields", "basis"}:
        raise Invalid("使用范围包含未知字段")
    for key in ("starts_at", "expires_at", "max_days"):
        if key in scope and (type(scope[key]) is not int or not 0 < scope[key] <= 253402300799):
            raise Invalid("授权日期或区间无效")
    if scope.get("expires_at", 253402300799) <= scope.get("starts_at", 0):
        raise Invalid("授权到期时间应晚于生效时间")
    if scope.get("basis", "user") not in ("user", "contract"):
        raise Invalid("使用依据无效")
    for key in ("recipients", "fields"):
        if key in scope:
            values = scope[key]
            if not isinstance(values, list) or len(values) > 64 or any(
                    not isinstance(v, str) or not KEY.fullmatch(v) for v in values):
                raise Invalid("使用对象或字段无效")
    rules = scope.get("rules", [])
    if not isinstance(rules, list) or len(rules) > 64:
        raise Invalid("请核对各市场的使用范围")
    for rule in rules:
        if (not isinstance(rule, dict) or set(rule) - {"market", "capability", "upstream", "rights"}
                or rule.get("market") not in MARKETS or rule.get("capability") not in CAPABILITIES
                or "rights" not in rule or ("upstream" in rule and (
                    not isinstance(rule["upstream"], str) or not KEY.fullmatch(rule["upstream"])))):
            raise Invalid("请核对市场、能力和实际上游")
    for rule in [scope, *rules]:
        rights = rule.get("rights", {})
        if not isinstance(rights, dict) or set(rights) - set(ACTIONS) or any(
                value not in ("allow", "deny", "unknown") for value in rights.values()):
            raise Invalid("各项使用范围只能为已允许、禁止或待确认")
    return scope


@dataclass(frozen=True)
class Connection:
    principal: str
    profile: str
    connection_id: str
    adapter_id: str
    meta: ProviderMeta
    revision: int
    scope_revision: int
    credential_revision: int
    scope: dict | None
    enabled: bool
    configured: bool
    priority: int
    epoch: str = ""
    endpoint_key: str = ""

    def rights(self, market: str, capability: str, upstream: str) -> dict[str, str]:
        scope = self.scope or {}
        base = {}
        if self.adapter_id == "directory" and self.profile == "personal" and self.scope is not None:
            base.update({"query":"allow","local":"allow","test":"allow","verify":"allow","directory":"allow"})
        personal = (self.profile == "personal" and self.scope is not None
                    and scope.get("basis") != "contract")
        # Extra accounts keep their own grants. Defaults follow the built-in connection only.
        public = (personal and self.meta.provider_kind == "builtin"
                  and self.adapter_id in PUBLIC_BUILTIN
                  and self.connection_id == self.adapter_id)
        top = scope.get("rights", {})
        if market == "CN":
            if personal:
                base.update(PERSONAL)
            base.update(top)
        elif public and market in MARKETS:
            # Basic reads follow the same personal defaults as Shanghai and Shenzhen.
            # Extra rights stay unknown unless a market rule grants them.
            # Top-level Shanghai/Shenzhen grants do not open other markets.
            base.update(PERSONAL)
            for action, value in top.items():
                if value == "deny" or (action in PERSONAL and value in ("allow", "unknown", "deny")):
                    base[action] = value
        rules = [r["rights"] for r in scope.get("rules", ())
                 if (r["market"], r["capability"], r.get("upstream", upstream)) == (market, capability, upstream)]
        result = {}
        for action in ACTIONS:
            values = {r[action] for r in rules if action in r}
            if base.get(action) == "deny" or "deny" in values:
                result[action] = "deny"
            elif not values:
                result[action] = base.get(action, "unknown")
            else:
                result[action] = "allow" if values == {"allow"} else "unknown"
        return result

    def decide(self, request: DataRequest, upstream: str, now: float, *, binding=False) -> str:
        if self.profile != request.profile or self.principal != request.principal:
            return "wrong_owner"
        if not self.enabled:
            return "disabled"
        if not self.configured:
            return "unconfigured"
        if request.capability == "intraday_ohlcv" and (
                request.asset_class != "a_share" or
                (self.adapter_id, request.adjustment) not in (("baostock","qfq"), ("akshare","none"))):
            return "unsupported"
        if request.capability == "sector_membership" and (
                self.adapter_id not in ("directory","akshare") or request.asset_class != "a_share"):
            return "unsupported"
        if request.capability == "company_universe" and (
                self.adapter_id != "directory" or request.market not in ("CN","BSE")):
            return "unsupported"
        if self.meta.provider_kind == "http_custom":
            from .transport import custom_endpoint_allowed
            if (self.adapter_id in UPSTREAMS or self.adapter_id.startswith("conn_")
                    or not custom_endpoint_allowed(self.meta.endpoint_url)):
                return "unsupported"
        if request.market not in markets_for(self.adapter_id, request.capability, upstream):
            return "unsupported"
        if request.market != "CN" and self.adapter_id != "directory" and (
                set(request.actions) & {"scheduled", "backtest", "notify"}
                or request.capability != "hk_quote" and request.asset_class != (
                    "hk_stock" if request.market == "HKEX" else "a_share")):
            return "unsupported"
        if request.asset_class == "hk_stock" and request.market != "HKEX":
            return "unsupported"
        if self.scope is None:
            return "error"
        if self.scope.get("starts_at", 0) > now:
            return "not_started"
        if self.scope.get("expires_at", float("inf")) <= now:
            return "expired"
        if (request.capability not in self.meta.capabilities or request.market not in MARKETS or
                upstream not in upstreams(self.adapter_id, request.capability, request.asset_class)):
            return "unsupported"
        if not request.actions or set(request.actions) - set(ACTIONS):
            return "unknown"
        rights = self.rights(request.market, request.capability, upstream)
        decisions = {rights[a] for a in request.actions}
        if "deny" in decisions:
            return "deny"
        if decisions != {"allow"}:
            return "unknown"
        if "session" in request.actions and ("recipients" in self.scope or "expires_at" in self.scope):
            return "recipient"
        if "recipients" in self.scope and set(request.actions) & {"notify", "model", "session", "report", "raw_export"}:
            if not request.recipient or request.recipient not in self.scope["recipients"]:
                return "recipient"
        if "fields" in self.scope and ("session" in request.actions or not request.required_fields or
                                       set(request.required_fields) - set(self.scope["fields"])):
            return "fields"
        # An agreement names a capability, not a date range. Only its empty
        # template can defer the check. The caller cannot submit this flag.
        window = any(v is not None for v in (request.start_date,request.end_date,request.expected_sessions))
        needs_window = request.capability in ("daily_ohlcv","intraday_ohlcv","index_daily","hk_quote","research_table","announcements")
        if "max_days" in self.scope and (window or (needs_window and not (binding and request.symbol is None))):
            if not request.start_date or not request.end_date:
                return "range_exceeded"
            try:
                days = (date.fromisoformat(request.end_date) - date.fromisoformat(request.start_date)).days + 1
            except (TypeError, ValueError):
                return "error"
            if days < 1 or days > self.scope["max_days"]:
                return "range_exceeded"
        return "allow"
