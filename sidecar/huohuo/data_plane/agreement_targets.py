"""Derive the permitted work from business records, never from a proposed binding."""
from __future__ import annotations

import json
from dataclasses import dataclass, field

from ..contracts import Invalid
from ..execution import Conflict, digest
from ..market.history_window import minute_adjustment, planned_start
from ..research_partner.contact_rules import quote_fields
from ..research_partner.price_execution import eligible
from .contracts import DataRequest
from .tasks import RESEARCH, STRATEGY, _CAPABILITIES

PROGRAM = ("query", "local", "compute", "evidence", "derived", "scheduled")
FALLBACK = ("timeout", "unavailable", "rate_limited", "empty", "incomplete", "inactive")


def need(capability, *, market="CN", asset="a_share", adjustment="none", required=True):
    return {"key":"/".join((market,capability,asset,adjustment)), "capability":capability,
            "market":market, "asset_class":asset, "adjustment":adjustment, "required":required}


def request(principal, entry, actions):
    return DataRequest(entry["capability"], principal=principal, market=entry["market"],
                       asset_class=entry["asset_class"], adjustment=entry["adjustment"], actions=actions,
                       required_fields=("price","as_of") if entry["capability"] == "quote_snapshot" else ())


def mandate_needs(scope, policy):
    if policy.get("mode") == "due_reminder":
        return [need("trading_calendar")]
    operation = scope.get("operation")
    capability = _CAPABILITIES.get(operation)
    if not capability:
        return []
    from ..investment.instruments import instrument
    from ..index_quotes import index_for, is_index
    from ..research_partner.intraday import is_monitor
    exchange = scope.get("exchange")
    market = {"BSE":"BSE", "HKEX":"HKEX"}.get(exchange, "CN")
    asset = "a_share"
    if is_index(scope):
        if not index_for(scope):
            return []
        asset = "index"
    elif operation in ("market_quote", "market_technical") and market == "CN":
        try:
            identity = instrument(scope.get("entity_id","").rsplit(":",1)[-1])
        except Invalid:
            return []
        if exchange and exchange != identity["exchange"]:
            return []
        asset = "etf" if identity["asset_type"] == "fund" else asset
    needs = [need(capability, market=market, asset=asset,
                  adjustment="qfq" if operation == "market_technical" else "none")]
    if is_monitor(scope, policy) or operation in ("quote_snapshot", "market_technical", "market_brief") or (
            policy.get("schedule") or {}).get("trading_days_only"):
        needs.append(need("trading_calendar", market=market))
    if operation == "market_brief":
        needs.extend([need("quote_snapshot", market=market, asset="index"),
                      need("news", market=market, required=False)])
    return needs


@dataclass
class Target:
    principal: str
    kind: str
    id: str
    name: str
    state: str
    revision: int
    generation: int
    needs: list
    actions: tuple
    business_key: str
    scope: dict
    detail: dict = field(default_factory=dict)
    version: int = 0
    bindings: list = field(default_factory=list)
    current: bool = False
    reference_id: str | None = None
    quote_fields: tuple[str, ...] = ("price",)

    @property
    def key(self):
        return ("strategy/" if self.kind == "strategy" else "mandate/") + self.id

    @property
    def stamp(self):
        return digest([self.principal, self.key, self.business_key, self.revision, self.state,
                       self.generation, self.version, self.detail])

    @property
    def scope_key(self):
        if self.kind == "strategy":
            # A completed backtest increments the display revision. Its own result
            # must not revoke the data scope or require approval on every run.
            return digest([self.principal,self.key,self.business_key,self.state,self.generation,
                           self.version,self.bindings])
        return digest(["approved-v1", self.stamp, self.bindings])

    def load(self, registry):
        row = registry.store.repositories.agreements.latest(self.principal, self.key)
        return self.apply_agreement(registry, row)

    def apply_agreement(self, registry, row):
        if row:
            self.version = row["version"]
            self.bindings = json.loads(row["bindings"])
            self.current = bool(self.bindings and self.needs and row["business_key"] == self.business_key
                                and row["epoch"] == registry.epoch)
        return self


def mandates(registry, principal, mid=None):
    rows = registry.store.repositories.agreements.active_mandates(principal, mid)
    for row in rows:
        revision = {"goal": row["goal"], "scope": json.loads(row["scope_json"]),
                    "contact_policy": json.loads(row["contact_policy_json"]), "basis": json.loads(row["basis_json"])}
        target = mandate_target(principal, row, revision, row["generation"])
        if target:
            yield target.load(registry)


def mandate_target(principal, mandate, revision, generation):
    """单条读取和分页摘要使用同一份来源需求、范围签名与生效条件。"""
    if mandate["status"] not in ("tracking", "paused"):
        return None
    scope, policy, basis = revision["scope"], revision["contact_policy"], revision["basis"]
    mode = policy.get("mode","condition")
    trading = (policy.get("schedule") or {}).get("trading_days_only",False)
    if scope.get("kind") == "strategy_validation" or (mode == "due_reminder" and not trading):
        return None
    kind = "position" if basis.get("position_risk") else "watch" if basis.get("t_trade") else "mandate"
    program = kind == "position" or mode == "due_reminder" or eligible({"scope":scope,"contact_policy":policy})
    actions = PROGRAM if program else (*RESEARCH,"derived","scheduled")
    if scope.get("operation") == "market_brief":
        actions += ("batch",)
    needs = mandate_needs(scope,policy)
    business = digest([mandate["current_revision"],scope,policy,needs,actions])
    marker = basis.get("t_trade") or {}
    watch = marker.get("kind") == "t_watch"
    name = f"{marker.get('ticker','')} 低吸后做T观察" if watch else revision["goal"]
    return Target(principal,kind,mandate["mandate_id"],name,mandate["status"],mandate["current_revision"],
                 generation,needs,actions,business,scope,{"mode":mode,"trading_days_only":trading,
                  "subject":scope.get("entity_id","").rsplit(":",1)[-1],"exchange":scope.get("exchange"),
                  **({"requires_low_quote":True} if watch else {})},
                 reference_id=(marker.get("source_decision_id") or "") if watch else None,
                 quote_fields=quote_fields(policy.get("condition")) if scope.get("operation") == "market_quote"
                 else ("price",))


def strategy_needs(record, plan):
    assets = {"etf" if item.get("attributes",item).get("asset_type") == "fund" else "a_share"
              for item in record["securities"]}
    timeframe = record["rule"]["timeframe"] if record["kind"] == "composable" else "1d"
    if timeframe == "1d":
        needs = [need("daily_ohlcv",asset=a,adjustment="qfq" if a=="a_share" else "none") for a in sorted(assets)]
    else:
        adjustment = minute_adjustment(timeframe, plan["lookback_days"])
        needs = [need("intraday_ohlcv", adjustment=adjustment)]
    needs.extend([need("trading_calendar"), need("index_daily",asset="index",required=False)])
    return needs


def draft_strategy(registry, principal, record, plan=None):
    """Build a strategy target before or after enrollment, without writing an agreement."""
    from ..research_partner.strategy_plans import read
    from ..strategies.storage import Documents
    service = getattr(registry.store, "strategies", None)
    if not service:
        raise Conflict("策略服务尚未就绪")
    plan = plan or read(service, principal)
    docs = Documents(registry.store, principal)
    needs = strategy_needs(record, plan)
    policy = {k:plan[k] for k in ("daily_time","lookback_days","retest_days")}
    actions = (*STRATEGY,"scheduled")
    definition = {k:record.get(k) for k in ("securities","kind","params","definition_version","asset_pool",
                  "plugin_ref","direction","source_evidence_ids","rule_semantics_version","requires_volume_verified")}
    if record["kind"] == "composable":
        definition.update(rule=record["rule"],universe=record.get("universe"))
    member = record["id"]
    business = digest([member,definition,policy,needs,actions])
    meta = docs.get("shadows","meta:"+member) or {}
    shadow = bool(meta) or record.get("status") == "shadow"
    limits = {}
    if band := record.get("universe"):
        from ..strategies.validation import membership_issue
        today = service.today()
        start = planned_start(today, plan["lookback_days"]).isoformat()
        limits = {"forward_only":not band.get("historical_backtest"),
                  "history_only":not band.get("future_shadow"),
                  "can_revalidate":bool("backtest" in plan["actions"] and not
                      membership_issue(band,"backtest",start,today.isoformat()))}
    enrolled = member in plan["strategy_ids"]
    return Target(principal,"strategy",member,record["name"],
                  "tracking" if plan["enabled"] and enrolled else "paused",
                  record.get("revision",1),plan["generation"],needs,actions,business,policy,
                  {**limits,"plan_revision":plan["revision"],"plan_id":plan["mandate_id"],
                   "daily_time":plan["daily_time"],"shadow":shadow,
                   "scheduled_shadow":"shadow" in plan["actions"],
                   "through":meta.get("through"),"lookback_days":plan["lookback_days"],
                   "enrolled":enrolled,"background_enabled":bool(plan["enabled"])}).load(registry)


def strategies(registry, principal, sid=None):
    from ..research_partner.strategy_plans import read
    from ..strategies.storage import Documents
    service = getattr(registry.store, "strategies", None)
    if not service:
        return
    plan = read(service,principal)
    docs = Documents(registry.store,principal)
    for member in plan["strategy_ids"]:
        if sid is not None and sid != member:
            continue
        record = docs.get("strategies",member)
        if not record:
            raise Conflict("定期回测成员已变化，请检查计划")
        yield draft_strategy(registry, principal, record, plan)


def targets(registry, principal):
    yield from mandates(registry,principal)
    yield from strategies(registry,principal)


def lookup(registry, principal, key):
    if not isinstance(key,str) or "/" not in key:
        raise Invalid("请指定要处理的任务")
    kind, identity = key.split("/",1)
    reader = {"strategy":strategies, "mandate":mandates}.get(kind)
    if reader and identity:
        target = next(reader(registry,principal,identity),None)
        if target:
            return target
    raise Conflict("任务或计划成员已更改，请刷新")
