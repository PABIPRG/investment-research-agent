"""Recommend compliant primary and backup sources without writing agreements."""
from __future__ import annotations

from copy import deepcopy
from dataclasses import replace

from ..contracts import Invalid, canonical
from ..execution import Conflict
from .agreement_routes import option
from .agreement_targets import FALLBACK, request
from .evidence import SESSION_ACTIONS
from .policy import MARKETS, checked_scope, markets_for, upstreams
from .routing import plan
from .tasks import STRATEGY

BASIC = ("query", "local", "compute")
GRANTABLE = tuple(a for a in (*STRATEGY, "scheduled") if a not in BASIC)
CHAT = (*SESSION_ACTIONS, "local")
RIGHT_LABELS = {
    "test": "连接检测", "verify": "样本核验", "query": "查询", "local": "本地查看",
    "compute": "本地计算", "directory": "核对证券身份", "model": "发送给模型",
    "session": "进入对话历史", "evidence": "保存必要依据", "batch": "批量查询",
    "scheduled": "后台定时访问", "backtest": "本地回测", "retain": "保存明细",
    "derived": "保存计算结果", "report": "导出分析结论", "raw_export": "导出明细",
    "notify": "发送通知",
}
MARKET_LABELS = {"CN": "沪深", "BSE": "北交所", "HKEX": "港股"}
CAPABILITY_LABELS = {
    "daily_ohlcv": "日线行情", "intraday_ohlcv": "分钟行情", "trading_calendar": "交易日历",
    "index_daily": "指数日线", "quote_snapshot": "实时快照", "hk_quote": "港币柜台历史行情",
}
UPSTREAM_LABELS = {
    "sina": "新浪", "eastmoney": "东方财富", "tencent": "腾讯", "baostock": "BaoStock",
    "cninfo": "巨潮资讯", "tushare": "Tushare",
}
FALLBACK_LABELS = {
    "timeout": "请求超时", "unavailable": "来源故障", "rate_limited": "请求限流",
    "empty": "没有数据", "incomplete": "资料不完整", "inactive": "主源停用或授权失效",
}


def _market_sources(account, market, capability):
    return tuple(up for up in upstreams(account.adapter_id, capability)
                 if market in markets_for(account.adapter_id, capability, up))


def merge_grants(account, grants):
    """Resolve only the confirmed rights, preserving restrictions on every sibling."""
    if account.scope is None:
        raise Invalid("使用范围待核对，不能在这次确认里授权")
    if account.scope.get("basis") == "contract":
        raise Invalid("合同范围不能在这次确认里扩大")
    scope = deepcopy(account.scope)
    rules = scope.setdefault("rules", [])
    for grant in grants:
        market, cap, up = (grant[k] for k in ("market", "capability", "upstream"))
        sources = _market_sources(account, market, cap)
        if up not in sources:
            raise Invalid("该连接不提供指定市场和来源的资料")
        rights = account.rights(market, cap, up)
        changes = grant["rights"]
        if any(value != "allow" or rights.get(key) == "deny" for key, value in changes.items()):
            raise Invalid("已禁止的使用范围不能在这次确认里改为允许")
        # An old rule without an upstream applies to all of them. An additional
        # allow beside an unknown would still be unknown under Connection.rights.
        # Keep that unknown for other providers, even if they have an allow too.
        wildcard = {}
        specific = None
        for rule in rules:
            if (rule["market"], rule["capability"]) != (market, cap):
                continue
            if rule.get("upstream") == up:
                rule["rights"].update(changes)
                specific = rule
            elif "upstream" not in rule:
                for action in changes:
                    if rule["rights"].get(action) == "unknown":
                        wildcard[action] = rule["rights"].pop(action)
        if specific is None:
            rules.append(dict(market=market, capability=cap, upstream=up, rights=dict(changes)))
        if wildcard:
            for sibling in sources:
                if sibling != up:
                    rules.append(dict(market=market, capability=cap, upstream=sibling, rights=dict(wildcard)))
    scope["rules"] = [rule for rule in rules if rule["rights"]]
    candidate = replace(account, scope=checked_scope(scope))
    for grant in grants:
        effective = candidate.rights(grant["market"], grant["capability"], grant["upstream"])
        if any(effective.get(action) != "allow" for action in grant["rights"]):
            raise Invalid("使用范围仍受限制，请在资料源设置中核对")
    return candidate


def _grant(registry, route, req, permitted):
    account = route.account
    if registry.connections.pending_review(account):
        raise Invalid("恢复后的连接须先核对使用范围")
    rights = account.rights(req.market, req.capability, route.upstream)
    missing = {a: "allow" for a in req.actions if rights[a] != "allow"}
    if not missing or set(missing) - set(permitted):
        raise Invalid("请先核对本地查询和计算权限")
    grant = {**option(route), "market": req.market, "capability": req.capability, "rights": missing}
    candidate = merge_grants(account, [grant])
    if candidate.decide(req, route.upstream, registry._clock(), binding=True) != "allow":
        raise Invalid("该连接的使用对象、期限或字段限制不允许这项用途")
    return grant


def recommend(registry, target):
    """Use normal routing (including 'only') and prefer routes needing no grants."""
    bindings, grants = [], {}
    for spec in target.needs:
        if not spec["required"]:
            continue
        req = request(target.principal, spec, target.actions)
        routes, reasons = plan(registry, req, binding=True)
        choices = [(route, None) for route in routes if not registry.connections.pending_review(route.account)]
        if not choices:
            local, _ = plan(registry, replace(req, actions=BASIC), binding=True)
            for route in local:
                try:
                    grant = _grant(registry, route, req, GRANTABLE)
                except Invalid:
                    continue
                choices.append((route, grant))
        if not choices:
            restricted = any(reason in ("deny", "unknown", "fields", "recipient") for reason in reasons.values())
            return {"ready": False, "bindings": [], "grants": [],
                    "reason": "missing_permission" if restricted else "unavailable"}
        entry = {**spec, "fallback_on": []}
        for route, grant in choices:
            cid = route.account.connection_id
            if "primary" not in entry:
                entry["primary"] = option(route)
            elif entry["primary"]["connection_id"] != cid:
                entry.update(backup=option(route), fallback_on=sorted(FALLBACK))
            else:
                continue
            if grant:
                grants[cid, req.market, req.capability, route.upstream] = grant
            if "backup" in entry:
                break
        bindings.append(entry)
    return {"ready": True, "bindings": bindings, "grants": list(grants.values()),
            "reason": "missing_permission" if grants else "ready"}


def describe_binding(binding):
    parts = str(binding.get("key", "")).split("/")
    market = binding.get("market") or (parts[0] if parts else "")
    capability = binding.get("capability") or (parts[1] if len(parts) > 1 else binding.get("key", ""))
    primary = binding["primary"]
    name = primary.get("name") or primary["connection_id"]
    upstream = UPSTREAM_LABELS.get(primary["upstream"], primary["upstream"])
    text = (MARKET_LABELS.get(market, market) + " "
            + CAPABILITY_LABELS.get(capability, capability)
            + " 主用 " + name + "（" + upstream + "）")
    if binding.get("backup"):
        backup = binding["backup"]
        reasons = "、".join(FALLBACK_LABELS.get(r, r) for r in binding.get("fallback_on") or [])
        text += ("；仅在 " + reasons + " 时改用 "
                 + (backup.get("name") or backup["connection_id"])
                 + "（" + UPSTREAM_LABELS.get(backup["upstream"], backup["upstream"]) + "）")
    return text


def describe_grants(grants):
    lines = []
    for grant in grants:
        rights = "、".join(RIGHT_LABELS.get(a, a) for a in grant["rights"])
        lines.append(
            (grant.get("name") or grant["connection_id"]) + " · "
            + MARKET_LABELS.get(grant["market"], grant["market"]) + " · "
            + CAPABILITY_LABELS.get(grant["capability"], grant["capability"]) + " · "
            + UPSTREAM_LABELS.get(grant["upstream"], grant["upstream"])
            + "：允许" + rights
            + "。这项授权会持续保存在该连接上，其他任务使用同一来源时也按此范围检查。")
    return lines


def apply_grants(registry, principal, grants, *, revisions=None):
    """Only trust revisions written by earlier successful items in this locked batch."""
    catalog = registry.connections
    changed = {}
    by_connection = {}
    for grant in grants:
        by_connection.setdefault(grant["connection_id"], []).append(grant)
    for cid, rows in by_connection.items():
        account = catalog.get(principal, cid)
        if any(account.revision != (revisions or {}).get(cid, row["revision"]) for row in rows):
            raise Conflict("连接或使用范围已变化，请重新预览")
        if catalog.pending_review(account) or not account.enabled or not account.configured:
            raise Invalid("连接未启用、未配置或恢复后待核对")
        pending = [g for g in rows if any(account.rights(g["market"], g["capability"], g["upstream"])[a]
                                         != "allow" for a in g["rights"])]
        if not pending:
            continue
        updated = merge_grants(account, pending)
        catalog.bump(principal, cid)
        catalog.store.repositories.sources.update_account(
            principal, cid, registry._now_iso(), None, canonical(updated.scope))
        changed[cid] = catalog.get(principal, cid).revision
    return changed


def chat_grants(registry, principal, connection_id, market, capability, upstream=None):
    """An exact local route must be usable before we offer model forwarding."""
    from .verification import _sample
    catalog = registry.connections
    account = catalog.get(principal, connection_id)
    if market not in MARKETS or capability not in account.meta.capabilities:
        raise Invalid("该连接不提供指定市场或资料类型")
    if capability in ("company_universe", "security_directory"):
        raise Invalid("本地清单和证券名录不提供对话授权")
    if catalog.pending_review(account):
        raise Invalid("恢复后的连接须先核对使用范围")
    if (account.scope or {}).get("basis") == "contract":
        raise Invalid("合同范围不能在这次确认里扩大")
    sources = _market_sources(account, market, capability)
    if upstream is None and len(sources) == 1:
        upstream = sources[0]
    if upstream not in sources:
        raise Invalid("请指定该市场和资料类型对应的实际来源")
    # Reuse the probe's asset class and adjustment only. No probe or network request.
    sample, _ = _sample(account, capability, upstream, registry._clock(), market)
    local = replace(sample, actions=("query", "local"), symbol=None, start_date=None,
                    end_date=None, connection_ids=())
    routes, _ = plan(registry, local, binding=True, candidate_id=connection_id)
    if not routes:
        raise Invalid("请核对所选连接的启用状态、凭据、取数偏好和本地查询权限")
    req = replace(local, actions=CHAT)
    if account.decide(req, upstream, registry._clock(), binding=True) == "allow":
        raise Invalid("对话权限已经允许，无需再次确认")
    return [_grant(registry, routes[0], req, CHAT)]


def issue(registry, target, state, *, background):
    """Project the same membership and agreement state for list and detail views."""
    if target is None:
        return {"status": "not_enrolled", "reason": "未加入后台验证", "recover": "enroll"}
    if not background:
        return {"status": "background_off", "reason": "后台验证已关闭", "recover": "enable"}
    if state == "ready":
        return {"status": "ready", "reason": ""}
    rec = recommend(registry, target)
    if target.current:
        recover = "manage" if rec["ready"] else "configure"
        reason = ("约定来源缺少使用权限，请改选或重新确认来源"
                  if rec["reason"] == "missing_permission" or rec.get("grants")
                  else "约定的来源不可用")
        return {"status": "unavailable", "reason": reason, "recommendation": rec, "recover": recover}
    if rec["ready"] and rec["grants"]:
        return {"status": "missing_permission", "reason": "需要确认回测和后台使用权限",
                "recommendation": rec, "recover": "bind"}
    if rec["ready"]:
        return {"status": "unbound", "reason": "尚未确认资料源", "recommendation": rec,
                "recover": "bind"}
    if rec["reason"] == "missing_permission":
        return {"status": "missing_permission", "reason": "现有来源缺少使用权限或已被禁止",
                "recommendation": rec, "recover": "configure"}
    return {"status": "unavailable", "reason": "当前没有可用的行情或日历来源",
            "recommendation": rec, "recover": "configure"}
