"""Resolve market sections with the same program-owned request, execution and quota as research."""
from __future__ import annotations

from datetime import date, datetime

from ..contracts import Invalid
from ..data_plane import DataRequest, ProviderUnavailableError
from ..data_plane.routing import recheck
from .contracts import CN, envelope, latest_time, number, source_time
from .quotes import INDICES
from .technical import _technical_result

_QUOTE_KEYS = ("code","name","index_id","source_symbol","price","previous_close","as_of","fetched_at","observed_at","currency",
               "instrument_key","unit","price_type","adjustment","units","volume","turnover","pct_change",
               "volume_ratio","amount_yi","source","source_url","time_known","delayed")
_NEWS_KEYS = ("code","title","content","published_at","time_known","source","url","observed_at","provider")


def unavailable(reason):
    result = envelope("data_plane",{},status="unavailable",complete=False,
                      warnings=["资料来源或使用范围需要核对，请在资料源设置中查看。"])
    result["reason"] = reason
    return result


def _fetch(market, capability, symbol=None, *, actions=(), **kwargs):
    return market.gateway.fetch(DataRequest(capability,symbol,principal=market.principal,
                                actions=("query","local",*actions),**kwargs))


def _quotes(market,codes,*,indices=False):
    from ..investment.instruments import instrument
    groups = {}
    for code in codes:
        asset = "index" if indices else "etf" if instrument(code)["asset_type"] == "fund" else "a_share"
        groups.setdefault(asset,[]).append(code)
    rows, references = [], []
    for asset,requested in groups.items():
        response = _fetch(market,"quote_snapshot",requested[0] if len(requested)==1 else None,
                          asset_class=asset, params={"codes":requested,"normalized":True},
                          actions=("batch",) if len(codes)>1 else (),required_fields=("price","as_of"))
        source = response.provenance
        references.append(source)
        for item in response.records:
            row = {key:item[key] for key in _QUOTE_KEYS if key in item}
            row.update(source=source["upstream"],connection_id=source["connection_id"],
                       source_revision=source["revision"],source_execution=source["execution_id"])
            rows.append(row)
    return envelope("+".join(dict.fromkeys(s["upstream"] for s in references)),
                    {"items":rows,"codes":codes,"missing_codes":[c for c in codes if not any(r["code"]==c for r in rows)]},
                    as_of=latest_time(r.get("as_of") for r in rows),complete=len(rows)==len(codes))


def _technical(market,code,lookback):
    calendar = _fetch(market,"trading_calendar")
    cutoff = market.gateway._completed_cutoff()
    sessions = sorted({row["trade_date"] for row in calendar.records if row.get("trade_date","") <= cutoff})[-lookback:]
    if len(sessions) != lookback or not sessions[0]:
        return unavailable("CALENDAR_UNKNOWN")
    data = _fetch(market,"daily_ohlcv",code,start_date=sessions[0],end_date=sessions[-1],adjustment="qfq",
                  actions=("compute",),strict_window=True,expected_sessions=tuple(sessions))
    fields = ("date","open","high","low","close","volume","amount")
    bars = [{k:v for k,v in row.items() if k in fields} for row in data.records]
    if not data.volume_verified:
        for row in bars:
            row.update(volume=None,amount=None)
    result = _technical_result(code,lookback,bars,data.provenance["upstream"],data.adjustment,
                               [] if data.volume_verified else ["成交量单位待核实，不参与量价判断"],
                               data.volume_verified,reference_date=date.fromisoformat(sessions[-1]))
    if not data.volume_verified:
        result["data"]["units"].update(volume="unknown",amount="unknown")
    return result


def _news(market,request):
    code = request.get("code")
    data = _fetch(market,"news",code,params={"limit":request.get("limit",10),"normalized":True},
                  allowed_upstreams=("eastmoney",) if code else ("sina","cls"))
    items = [{k:r[k] for k in _NEWS_KEYS if k in r} for r in data.records[:request.get("limit",10)]]
    return envelope(data.provenance["upstream"],{"items":items,"code":code},
                    as_of=latest_time(r.get("published_at") for r in items),
                    status="ok" if items else "empty",complete=False,
                    warnings=["仅覆盖本次已核对的资讯接口，不能据此判断没有其他公告或新闻。"])


def _brief(market,request,execution_at):
    # No substitution of intraday snapshots for a historical close. Incomplete
    # sections remain visible for interactive research and cannot trigger a job.
    stamp = source_time(execution_at or market.now())
    if not stamp:
        return unavailable("TIME_UNKNOWN")
    sections = {}
    for key,reader in (("quotes",lambda:_quotes(market,request["codes"])),
                       ("indices",lambda:_quotes(market,list(INDICES),indices=True)),
                       ("news",lambda:_news(market,{"limit":10}))):
        try:
            item = reader()
            if item.get("as_of") and datetime.fromisoformat(item["as_of"]) > datetime.fromisoformat(stamp):
                item = unavailable("AFTER_CUTOFF")
            sections[key] = item
        except ProviderUnavailableError as exc:
            sections[key] = unavailable(exc.code)
    if not any(s["status"] == "ok" for s in sections.values()):
        return unavailable("NO_SECTION")
    return envelope("market_brief",{"period":request["period"],**sections,
                    "news_cutoff":stamp,"technical":{},"directed_news":{},
                    "breadth":unavailable("NOT_VERIFIED"),"industry_context":unavailable("NOT_VERIFIED")},
                    as_of=latest_time(s.get("as_of") for s in sections.values()),complete=False,
                    warnings=["仅列已核实的即时资料，未确认完整收盘口径和简报覆盖，不能用于自动触发。"])


def query(market,request,execution_at=None):
    gateway = market.gateway
    if gateway.current is None:
        with gateway.execution(budget=22):
            return query(market,request,execution_at)
    run = gateway.current
    start = len(run.sources)
    try:
        op = request["operation"]
        if op == "quotes":
            data = _quotes(market,request["codes"],indices=request.get("asset_scope") == "index")
        elif op == "technical":
            data = _technical(market,request["code"],request["lookback"])
        elif op == "news":
            data = _news(market,request)
        elif op == "scan":
            response = _fetch(market,"market_scan",params=request,actions=("batch","compute"))
            data = response.raw_meta["envelope"]
        else:
            data = _brief(market,request,execution_at)
        result = market._normalize(data, request)
        run.check()
        with gateway.registry.store.read_snapshot():
            for ref in run.sources[start:]:
                recheck(gateway.registry,market.principal,ref,ref["actions"])
        return result
    except ProviderUnavailableError as exc:
        return unavailable(exc.code)
    except (KeyError,TypeError,ValueError,Invalid):
        return unavailable("UNVERIFIED_SOURCE")
