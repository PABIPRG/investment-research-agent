"""Bind a simulation to one approved validation and one uninterrupted price history."""
from __future__ import annotations

import json

from ..contracts import Invalid
from ..execution import Conflict, digest
from ..data_plane.agreement_targets import strategies
from ..data_plane.approved_execution import Guard
from ..data_plane.bound_jobs import check_sources
from ..data_plane.contracts import ProviderUnavailableError

RECHECK = "请按当前约定重新回测，核对完整区间和实际来源后再确认模拟起点"


class ContinuityBreak(Invalid):
    """A verified change to the input, distinct from a failed/incomplete fetch."""


def pause(docs, sources, run, state_version):
    # The failed response cannot write measurements. Mark a break only while
    # this exact execution and the previous checkpoint still belong to us.
    with docs.store.transaction():
        row = docs.store.repositories.strategies.run_status(run, docs.principal)
        if not row or row[0] != "running" or docs.version()!=state_version:
            return
        sources.check()
        target = sources.approved.target
        check_sources(target, sources.sources)
        sources.gateway.ledger.authorize(docs.principal, sources.sources, target.actions)
        key = "meta:"+target.id
        if docs.get("shadows",key):
            docs.update("shadows",key,paused_at_run=run)


def membership(target):
    # Plan generations cancel workers. Changing a sibling is not a change to
    # the retained member's approved definition or historical input contract.
    return digest([target.principal,target.key,target.business_key,target.version,target.bindings])


def member(docs, sid):
    registry = docs.store.source_gateway.registry
    return next(strategies(registry, docs.principal, sid), None)


def _routes(guard):
    return [(key, [(r.account.connection_id, r.account.revision, r.account.credential_revision,
                    r.account.scope_revision, r.upstream, r.upstream_revision, r.direct_revision)
                   for r in routes]) for key, (_, _, routes) in guard.entries.items()]


def forward_only(strategy):
    band = strategy.get("universe") or {}
    return bool(band.get("future_shadow") and not band.get("historical_backtest"))


def preview(docs, strategy, action):
    """No network access in a preview. Resolve a route again before the first read."""
    sid = strategy["id"]
    target = member(docs, sid)
    if not target or not target.bindings:
        if action == "shadow":
            if forward_only(strategy):
                raise Invalid("请先将策略加入计划并确认资料源，再确认正向跟踪的起点")
            raise Invalid("请先将策略加入定期回测，确认资料源并完成回测")
        return None, "本次按即时查询的资料范围回测，不能用来开启模拟。"
    try:
        guard = Guard(docs.store.source_gateway.registry, target)
    except ProviderUnavailableError:
        raise Invalid("策略的资料源待重新确认或已暂停，请先核对来源约定") from None
    stamp = {"scope":target.scope_key, "routes":digest(_routes(guard))}
    if action == "backtest":
        names = [b["primary"]["name"] for b in target.bindings if b["required"]]
        return stamp, "按已确认的来源约定取数，主用" + "、".join(names) + "。换源时重取整个区间。"
    old = docs.get("shadows","meta:"+sid)
    if forward_only(strategy):
        from .sources import definition_inputs
        definition_inputs(docs.store,docs.principal,strategy,target.actions)
        if not old:
            cutoff = docs.store.source_gateway._completed_cutoff()
            as_of = strategy["universe"]["as_of"]
            if cutoff <= as_of:
                raise Invalid(f"名单来自 {as_of}，请等下一个交易日收盘后再确认模拟起点")
            names = "、".join(b["primary"]["name"] for b in target.bindings if b["required"])
            return {**stamp,"start":cutoff,"trajectory":None}, (
                f"按约定从{names}取数，以 {cutoff} 或之前最近的收盘为起点。"
                f"只跟踪 {as_of} 之后的行情，之前的行情仅用于计算指标，不回填收益。")
    origin = verified(docs, strategy, target)
    if old and not old.get("segment"):
        raise Invalid(RECHECK)
    start = old["track_from"] if old else origin["through"]
    labels = "、".join(a["name"]+"（"+a["upstream"]+"）" for a in origin["sources"])
    summary = (f"当前名单正向跟踪，实际采用{labels}。" if forward_only(strategy)
               else f"回测复核 {origin['from']} 至 {origin['through']}，实际采用{labels}。")
    if old:
        summary += f"沿用 {start} 开始的模拟记录，已核对至 {old['through']}。"
    else:
        prior = archives(docs, {sid}).get(sid, [])
        if prior:
            summary += f"上段截止 {prior[0]['through'] or '待核实'}，历史单独保留。"
        summary += f"从 {start} 开始新一段模拟，重新计算收益，不继承旧仓位。"
    if target.detail.get("scheduled_shadow"):
        summary += "本次确认后按计划在收盘后更新这段模拟。"
    return {**stamp, "validated":strategy.get("backtest_run") or old["first_run"], "start":start,
            "trajectory":old["trajectory_id"] if old else None}, summary


def recheck_preview(docs, action, payload):
    if action not in ("backtest","shadow") or not getattr(docs.store,"source_gateway",None):
        return
    try:
        stamp, _ = preview(docs, docs.get("strategies",payload["strategy_id"]), action)
        if stamp == payload.get("source_stamp"):
            return
    except Invalid:
        pass
    raise Conflict("模拟起点、回测或来源已变化，请重新核对")


def _contract(target, inputs, evidence, costs):
    prices = [s for s in inputs if s["capability"] in ("daily_ohlcv","intraday_ohlcv","trading_calendar")]
    routes = {}
    for source in prices:
        item = {k:source[k] for k in ("connection_id","adapter_id","upstream","endpoint","market",
                                      "capability","asset_class","adjustment")}
        routes[digest(item)] = item
    fields = ("instrument_key","code","source_symbol","price_type","adjustment","frequency","calendar",
              "currency","normalization_version","data_contract_version","volume_unit","data_mode")
    contracts = [{k:r.get(k) for k in fields} for r in evidence]
    return digest([target.business_key, sorted(routes), contracts, costs])


def _prefix(evidence, through, fields):
    from .calculations import replay_bars
    return digest([[ev["code"],replay_bars(ev,through,fields)] for ev in evidence])


def validation(docs, target, inputs, evidence, report, strategy):
    from .calculations import bar_fields
    fields = bar_fields(strategy)
    check_sources(target, inputs)
    if not evidence or any(e["gaps"]["status"] != "complete" for e in evidence):
        raise Invalid("缺少完整回测区间，不能记录为可追踪的结果")
    first = evidence[0]["requested_window"][0]
    days = {ev["complete_through"] for ev in evidence}
    if len(days) != 1:
        raise Invalid("各证券截止日不一致，不能开始模拟")
    day = days.pop()
    sources = []
    for source in inputs:
        if source["capability"] not in ("daily_ohlcv","intraday_ohlcv","trading_calendar"):
            continue
        label = {k:source[k] for k in ("connection_id","upstream","capability","adjustment")}
        label["name"] = docs.store.source_gateway.registry.connections.get(
            docs.principal, source["connection_id"]).meta.display_name
        if label not in sources:
            sources.append(label)
    return {"from":first, "through":day, "sources":sources, "agreement":membership(target),
            "scope":target.scope_key,
            "basis":_contract(target,inputs,evidence,report.get("costs")),
            "bar_fields":list(fields),"prefix":_prefix(evidence,day,fields)}


def discontinuity(old, origin, evidence):
    if not old:
        return False
    if old.get("paused_at_run") or old.get("segment") != origin["basis"] or old.get("agreement") != origin["agreement"]:
        return True
    # A rolling test may have a shorter window than the simulation. Only
    # compare a prefix when the entire checkpoint is present. The next
    # simulation always independently verifies all bars from history_from.
    if origin["from"] <= old["history_from"] and origin["through"] >= old["through"]:
        rows = [{**ev,"records":[r for r in ev["records"] if (r.get("timestamp") or r["date"])[:10]>=old["history_from"]]}
                for ev in evidence]
        return _prefix(rows,old["through"],origin.get("bar_fields")) != old["prefix"]
    return False


def verified(docs, strategy, target):
    report = strategy.get("backtest") or {}
    origin = report.get("source_validation")
    old = docs.get("shadows","meta:"+target.id) or {}
    if forward_only(strategy):
        origin = old.get("forward_origin")
    if (not origin or old.get("paused_at_run") or origin["agreement"] != membership(target)
            or strategy.get("status") != "active"):
        raise Invalid(RECHECK)
    try:
        ledger = docs.store.source_gateway.ledger
        if forward_only(strategy):
            key = old["last_run"]
            row = docs.store.repositories.strategies.run(key)
            if not row or row["principal"] != docs.principal or row["status"] != "completed":
                raise Invalid(RECHECK)
            inputs = ledger.check(docs.principal,"shadow",key,target.actions,session=key,
                                  result=json.loads(row["result"]))
        else:
            inputs = ledger.check(docs.principal,"backtest_summary",
                strategy["backtest_run"],target.actions,result=report)
        actual = [s for s in inputs if s.get("target")==target.key]
        if not actual or any(s["agreement"] != origin["scope"] for s in actual):
            raise Invalid(RECHECK)
    except Invalid:
        raise Invalid(RECHECK) from None
    return origin


def active(docs, target):
    meta = docs.get("shadows", "meta:"+target.id)
    if not meta or not meta.get("segment"):
        return False
    try:
        proof = verified(docs, docs.get("strategies",target.id), target)
        return meta["segment"] == proof["basis"] and meta["agreement"] == proof["agreement"]
    except Invalid:
        return False


def automatic_origin(docs, target):
    """Only a new, explicitly approved strategy may bootstrap an empty trajectory."""
    strategy = docs.get("strategies", target.id) or {}
    report = strategy.get("backtest") or {}
    if (strategy.get("auto_shadow") is not True or docs.get("shadows","meta:"+target.id)
            or strategy.get("status") != "active" or strategy.get("evolve",{}).get("state") == "retired"
            or report.get("verification_status") != "passed" or report.get("thresholds_pass") is not True
            or not report.get("source_validation") or forward_only(strategy)):
        return None
    try:
        verified(docs,strategy,target)
    except Invalid:
        return None
    return strategy.get("backtest_run")


def readiness(docs, target):
    strategy = docs.get("strategies",target.id)
    if forward_only(strategy):
        return "active" if active(docs,target) else "confirm"
    try:
        verified(docs, strategy, target)
    except Invalid:
        return "backtest"
    return "active" if active(docs,target) else "confirm"


def checkpoint(docs, target, strategy, inputs, evidence, snapshot, updates, run):
    """Fresh complete window, same trading basis, same already-used bars, or no write."""
    sid = target.id
    old = docs.get("shadows", "meta:"+sid)
    first_live = not old and forward_only(strategy)
    origin = (validation(docs,target,inputs,evidence,{},strategy) if first_live
              else verified(docs, strategy, target))
    prior = old or origin
    if not evidence:
        raise Invalid(RECHECK)
    day = evidence[0]["complete_through"]
    if (any(ev["gaps"]["status"]!="complete" or ev["complete_through"] != day for ev in evidence)
            or (not old and day != origin["through"]) or day < prior["through"]):
        raise Invalid(RECHECK)
    if (old and (not old.get("segment") or old["agreement"] != origin["agreement"])
            or _contract(target,inputs,evidence,strategy["backtest"].get("costs")) != origin["basis"]):
        raise ContinuityBreak("实际来源或计算口径已变。" + RECHECK)
    if _prefix(evidence,prior["through"],origin.get("bar_fields")) != prior["prefix"]:
        raise ContinuityBreak("历史行情已有修订，暂停本次模拟。请重跑回测并重新确认起点")
    meta = next(v for _,k,v in updates if k=="meta:"+sid)
    if old and (meta.get("trajectory_id") != old["trajectory_id"] or old["segment"] != origin["basis"]):
        raise ContinuityBreak(RECHECK)
    tid = meta.setdefault("trajectory_id","STJ_"+digest([sid,run])[:24])
    meta.update(segment=origin["basis"], agreement=origin["agreement"], history_from=evidence[0]["requested_window"][0],
                prefix=_prefix(evidence,day,origin.get("bar_fields")), through=day,
                sources=origin["sources"], last_run=run)
    if first_live:
        meta.update(first_run=run,forward_origin=origin)
    snapshot.update(trajectory_id=tid, validated_by=strategy.get("backtest_run") or meta["first_run"])
    if strategy.get("definition_version") != 2:
        updates.append(("shadows", f"snapshot:{sid}:{tid}:{day}", snapshot))


def archives(docs, ids):
    result = {}
    rows = docs.store.repositories.strategies.archives(docs.principal)
    for row in rows:
        entry = json.loads(row[0])
        if entry["strategy_id"] in ids:
            result.setdefault(entry["strategy_id"],[]).append(entry)
    for items in result.values():
        items.sort(key=lambda i:i["number"], reverse=True)
    return result


def archive(docs, sid, reason):
    """Move only this member out of current projections. Its immutable runs remain intact."""
    from .legacy import shadow
    meta = docs.get("shadows", "meta:"+sid)
    if not meta:
        return None
    number = 1 + len(archives(docs, {sid}).get(sid,[]))
    tid = meta.get("trajectory_id") or "legacy-"+digest([sid,number,meta])[:24]
    history = []
    for day, row in sorted(docs.all("shadow_equity").items()):
        value = row.get("strategies",{}).pop(sid,None)
        if value is None:
            continue
        segment = value.get("trajectory_id",tid)
        docs.set("shadows",f"snapshot:{sid}:{segment}:{day}",value)
        if segment == tid:
            history.append({"date":day,"nav":value.get("nav")})
        if not row["strategies"]:
            docs.delete("shadow_equity",day)
        else:
            row["overall_nav"] = shadow._overall_nav(row["strategies"])
            docs.set("shadow_equity",day,row)
    entry = {"trajectory_id":tid,"strategy_id":sid,"number":number,"reason":reason,
             "track_from":meta.get("track_from"),"sources":meta.get("sources",[]),
             "through":history[-1]["date"] if history else meta.get("through"),"history":history}
    docs.set("shadows",f"archive:{sid}:{tid}",entry)
    db = docs.store.repositories
    keys = db.strategies.archive_ids(docs.principal, "meta:"+sid, "trades:"+sid, "pos:"+sid+":*")
    for (key,) in keys:
        if not key.startswith("pos:") or key.count(":")==2:
            docs.set("shadows",key+":"+tid,docs.get("shadows",key))
            docs.delete("shadows",key)
    db.signals.remove_positions(docs.principal, sid)
    db.notifications.cancel_archived(docs.principal, sid)
    return tid
