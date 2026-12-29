"""A read-only, network-free preview and one explicitly requested capability probe."""
from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from ..contracts import Invalid, canonical
from ..execution import Conflict, digest
from .contracts import DataPlaneError, DataRequest, ProviderUnavailableError
from .policy import markets_for, upstreams
from .routing import _direct, plan, validate


def _sample(c, cap, up, now, market=None):
    market = market or markets_for(c.adapter_id, cap, up)[0]
    end = datetime.fromtimestamp(now,ZoneInfo("Asia/Shanghai")).date() - timedelta(days=1)
    start = end - timedelta(days=6)
    symbol, asset, params = "600519", "a_share", {}
    if market == "HKEX" and c.adapter_id != "directory" and cap != "hk_quote":
        symbol, asset = "00700", "hk_stock"
    if market == "BSE":
        symbol = "920185"
    window = cap in ("daily_ohlcv","index_daily","announcements","trading_calendar")
    adjustment = "none"
    if cap == "intraday_ohlcv":
        params, window = {"timeframe":"30m"}, True
        if up == "baostock":
            adjustment = "qfq"
    if cap == "sector_membership":
        symbol = None
        params = {"name":"光伏" if up == "cnindex" else "CPO"}
    if cap == "index_daily":
        symbol, asset = "000300", "index"
    if cap == "trading_calendar":
        symbol = None
    if cap == "quote_snapshot" and market == "CN":
        params = {"normalized":True,"codes":[symbol]}
    if cap == "news":
        symbol = symbol if up == "eastmoney" else None
        params = {"normalized":True,"limit":1}
    if cap == "security_directory" and c.adapter_id == "directory":
        symbol = None
        if up == "tencent":
            params = {"keyword":"600519"}
    req = DataRequest(cap, symbol, principal=c.principal, profile=c.profile, market=market,
                      actions=("test","verify"), asset_class=asset, upstream=up, params=params, adjustment=adjustment,
                      start_date=start.isoformat() if window else None, end_date=end.isoformat() if window else None,
                      connection_ids=(c.connection_id,), allowed_upstreams=(up,), fallback_on=())
    label = symbol or ("600519 联想" if up == "tencent" else "名录" if cap == "security_directory"
                       else "交易日历" if cap == "trading_calendar" else "最新快讯")
    if cap == "sector_membership":
        label = params["name"] + " · 当前成分"
    if cap == "intraday_ohlcv":
        label += " · 30 分钟样本"
    if window:
        label += f" · {start.isoformat()} 至 {end.isoformat()}"
    if cap in ("market_scan","research_table","hk_quote","company_universe"):
        label = ""
    return req, label


def describe(catalog, c, cap, up, market=None):
    now = catalog.registry._clock()
    req, label = _sample(c, cap, up, now, market)
    on, revision = catalog.upstream_state(c.principal,c.profile,up)
    direct, direct_revision = _direct(catalog,c,up)
    if not on or not direct:
        reason = "upstream_disabled"
    else:
        reason = c.decide(req,up,now)
    sample_id = digest([c.connection_id,c.revision,req.market,cap,up,revision,direct_revision,label])
    return req, {"market":req.market,"capability":cap,"upstream":up,"sample":label,"sample_id":sample_id,
                 "test_state":reason if label else "no_sample","upstream_enabled":on and direct,
                 "direct_revision":direct_revision,"upstream_revision":revision,
                 "rights":c.rights(req.market,cap,up)}


def coverage(catalog, c):
    return [describe(catalog,c,cap,up,market)[1] for cap in c.meta.capabilities
            for up in upstreams(c.adapter_id,cap) for market in markets_for(c.adapter_id,cap,up)]


def verify(gateway, principal, body):
    from .connections import _check_revision
    if not isinstance(body,dict) or body.get("action") != "verify" or set(body) != {
            "action","request_id","connection_id","expected_revision","market","capability","upstream","sample_id"}:
        raise Invalid("请确认本次检测的市场、能力、来源及样本")
    catalog = gateway.registry.connections
    cid, cap, up = (body[k] for k in ("connection_id","capability","upstream"))
    with catalog.store.transaction():
        prior = catalog.replay(principal,body,"personal")
        if prior is not None:
            return prior
        c = catalog.get(principal,cid)
        _check_revision(body,c.revision)
        if (cap not in c.meta.capabilities or up not in upstreams(c.adapter_id,cap)
                or body["market"] not in markets_for(c.adapter_id,cap,up)):
            raise Invalid("未提供指定市场或资料入口")
        request, sample = describe(catalog,c,cap,up,body["market"])
        if body["sample_id"] != sample["sample_id"]:
            raise Conflict("样本或实际来源已变化，请重新确认")
        routes, _ = plan(gateway.registry,request)
        if sample["test_state"] != "allow" or len(routes) != 1:
            raise Invalid("连接未启用、未配置、上游停用或检测范围待确认")
        receipt = {k: body[k] for k in ("request_id","action","market","connection_id","capability","upstream")}
        # Reservation survives interruptions. Never automatically replay a billable probe.
        catalog.save_receipt(principal,body,"personal",{**receipt,"status":"unknown","reason":"PENDING_OR_INTERRUPTED"})
    try:
        with gateway.execution(budget=18) as run:
            data = run.fetch(request)
            receipt.update(status="verified" if data.records else "empty", count=len(data.records))
    except (ProviderUnavailableError, DataPlaneError) as exc:
        receipt.update(status="unavailable",reason=exc.code)
    with catalog.store.transaction():
        try:
            validate(gateway.registry,request,routes[0])
        except ProviderUnavailableError:
            receipt.update(status="stale", reason="SOURCE_CHANGED")
            receipt.pop("count",None)
        else:
            details = {"sample":sample["sample"],"direct_revision":sample["direct_revision"],
                       **{k:receipt[k] for k in ("count","reason") if k in receipt}}
            catalog.store.repositories.sources.save_verification(
                principal=principal,
                connection_id=cid,
                market=request.market,
                capability=cap,
                upstream=up,
                revision=c.revision,
                upstream_revision=sample["upstream_revision"],
                status=receipt["status"],
                details=canonical(details),
                checked_at=gateway.registry._now_iso(),
            )
        catalog.store.repositories.sources.replace_receipt(canonical(receipt), principal, body["request_id"])
        gateway.registry._audit(principal,"connection_verify",cid,c.revision,canonical(receipt))
        return receipt
