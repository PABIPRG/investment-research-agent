"""The confirmed counter drives prices. An issuer filing can use its published primary code."""
from datetime import date, timedelta

from ....data_plane.contracts import DataRequest, ProviderUnavailableError
from ....data_plane.listed_sessions import ZONES
from ..context import ToolUnavailable
from ..helpers import entity_code, ok


def market_of(entity):
    market = entity.identifiers.get("exchange") if entity else None
    return market if market in ZONES else "CN"


def disclosure_code(entity, code):
    if market_of(entity) == "HKEX" and entity.attributes.get("currency") == "CNY":
        pair = entity.attributes.get("counter_codes") or []
        primary = [c for c in pair if c.startswith("0")]
        if len(pair) != 2 or code not in pair or len(primary) != 1 or not entity.attributes.get("isin"):
            raise ToolUnavailable("尚未核实同一股类的主柜台，无法定位公司披露。")
        return primary[0]
    return code


def _query(call, market, symbol, capability, **kwargs):
    gateway = getattr(call.ctx, "data_plane_gateway", None)
    if not gateway:
        raise ToolUnavailable("需要按市场核实资料来源。")
    req = DataRequest(capability, symbol, market=market, principal=call.ctx.data_plane_principal,
                      asset_class="hk_stock" if market == "HKEX" else "a_share", **kwargs)
    try:
        return gateway.fetch(req)
    except ProviderUnavailableError as exc:
        raise ToolUnavailable(str(exc)) from exc


def prices(call, entity):
    market, code = market_of(entity), entity_code(entity)
    if call.params.get("adjust", "none") != "none":
        raise ToolUnavailable("本市场仅支持不复权日线。")
    last = date.fromisoformat(call.params["end_date"]) if call.params.get("end_date") else call.ctx.today()
    first = (date.fromisoformat(call.params["start_date"]) if call.params.get("start_date")
             else last - timedelta(days=call.params.get("days", 365)))
    data = {"market":market, "code":code, "instrument_key":market+":"+code, "adjust":"none",
            "start_date":first.isoformat(), "end_date":last.isoformat(), "timezone":ZONES[market]}
    warnings, records = [], []
    try:
        bars = _query(call,market,code,"daily_ohlcv",start_date=first.isoformat(),end_date=last.isoformat())
        limit = min(160, call.params.get("limit", 120))
        records = list(reversed(bars.records[-limit:]))
        data.update(currency=bars.currency, coverage=bars.coverage, observed_at=bars.observed_at,
                    complete=bars.coverage.get("complete") is True, truncated=len(bars.records)>limit)
        warnings.extend(bars.warnings)
        if data["truncated"]:
            warnings.append(f"仅展示最近 {limit} 条，请按日期分段查询其余日线。")
    except ToolUnavailable:
        if not call.params.get("include_reference"):
            raise
        data.update(complete=False, history_status="unavailable")
        warnings.append("日线未取得，参考价不能代替日线。")
    if call.params.get("include_reference"):
        try:
            ref = _query(call,market,code,"quote_snapshot")
            data.update(reference=ref.records[0],currency=ref.currency)
            warnings.extend(ref.warnings)
        except ToolUnavailable:
            if not records:
                raise
            data["reference_status"] = "unavailable"
            warnings.append("参考价暂不可读，保留已核实的日线。")
    if records:
        data["records"], data["count"] = records, len(records)
    return ok(call, data=data, source="data_plane.sina_tencent", warnings=warnings)


def income(call, entity):
    code = entity_code(entity)
    market = market_of(entity)
    symbol = disclosure_code(entity,code)
    if call.params.get("cursor"):
        raise ToolUnavailable("这组报表按期间一次返回，请移除其他财报的续查编号。")
    end = call.params.get("as_of") or call.ctx.today().isoformat()
    settings = {"frequency":call.params.get("frequency","quarterly"),"periods":call.params.get("periods",8)}
    report = _query(call,market,symbol,"financial_summary",end_date=end,params=settings,upstream="eastmoney")
    return ok(call,records=report.records,source="data_plane.akshare",warnings=report.warnings,
              data={"code":code, "market":market, "disclosure_code":symbol,
                    "provider_id":report.provider_id, "as_of":end, **settings, **report.raw_meta,
                    "unit_note":"逐期核对合并利润表列报币种和单位，未经换汇。缺少附注时不能推断差异原因。"})
