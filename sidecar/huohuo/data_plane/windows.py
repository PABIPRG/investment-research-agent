"""Check coverage on one complete response. Never fill a hole from another response."""
from __future__ import annotations

import math
from dataclasses import replace

from .contracts import DataResponse, ProviderUnavailableError
from .point_in_time import select, validate_cutoff
from .providers.common import parse_day

BARS = ("daily_ohlcv", "index_daily")


class Rejected(Exception):
    def __init__(self, reason: str, message: str):
        self.reason = reason
        self.quality = None
        super().__init__(message)


def prepare(request, cutoff):
    validate_cutoff(request)
    if request.capability not in BARS:
        return request
    sessions = request.expected_sessions
    if sessions is None and isinstance(request.params.get("expected_sessions"), (list,tuple)):
        sessions = tuple(request.params["expected_sessions"])
    if request.strict_window and sessions is None:
        raise ProviderUnavailableError("交易日历待核实，无法确认完整区间", code="CALENDAR_UNKNOWN")
    start, end = parse_day(request.start_date), parse_day(request.end_date)
    if ((request.start_date and not start) or (request.end_date and not end) or (start and end and start > end)):
        raise ProviderUnavailableError("查询区间无效", code="INVALID_WINDOW", retryable=False)
    if sessions is not None:
        if not sessions:
            raise ProviderUnavailableError("该区间没有交易日", code="MARKET_CLOSED", retryable=False)
        if (any(not isinstance(s,str) or parse_day(s) != s for s in sessions)
                or list(sessions) != sorted(set(sessions))
                or (start and sessions[0] < start) or (end and sessions[-1] > end)):
            raise ProviderUnavailableError("交易日与请求区间不符", code="CALENDAR_INVALID", retryable=False)
        if request.market == "CN" and sessions[-1] > cutoff:
            raise ProviderUnavailableError("所需交易日还未收盘", code="MARKET_OPEN")
    return replace(request, expected_sessions=sessions)


def _number(x):
    return type(x) in (int,float) and math.isfinite(x)


def _check_mainland_quote(row):
    # Some parsers only attest the code. Never let a contradictory exchange,
    # unit or price basis disappear when projecting the compact alert inputs.
    from ..contracts import Invalid
    from ..investment.instruments import instrument
    try:
        identity = instrument(row.get("code"))
    except Invalid:
        raise Rejected("invalid","快照证券不属于当前市场") from None
    exchange = identity["exchange"]
    expected = {"market":"CN","exchange":exchange,"instrument_key":exchange+":"+row["code"],
                "currency":"CNY","unit":identity["quantity_unit"],"price_type":"exchange_last",
                "adjustment":"none","price_unit":"CNY/share"}
    if (any(k in row and row[k] != v for k,v in expected.items())
            or "units" in row and (not isinstance(row["units"],dict)
                                     or row["units"].get("price")!="CNY/share")):
        raise Rejected("invalid","报价的交易所、币种、单位或口径不符")


def _validate_bars(request, rows):
    days = []
    start, end = parse_day(request.start_date), parse_day(request.end_date)
    for row in rows:
        if request.symbol and any(row.get(k) is not None and str(row[k]) != request.symbol
                                  for k in ("symbol", "code")):
            raise Rejected("invalid", "日线中包含其他证券")
        day = parse_day(row.get("date",row.get("trade_date")))
        if not day and not (start or end or request.expected_sessions):
            continue
        if not day or (start and day < start) or (end and day > end):
            raise Rejected("invalid", "日线日期不在请求范围")
        days.append(day)
        if request.strict_window or request.expected_sessions:
            o,h,l,c = [row.get(k) for k in ("open","high","low","close")]
            if (not all(_number(x) and x > 0 for x in (o,h,l,c))
                    or not (l <= min(o,c) <= max(o,c) <= h)):
                raise Rejected("invalid", "日线价格待核实")
        for k in ("volume","amount"):
            if row.get(k) is not None and (not _number(row[k]) or row[k] < 0):
                raise Rejected("invalid", "成交量或成交额待核实")
        if request.requires_volume_verified and row.get("volume") is None:
            raise Rejected("invalid", "缺少核验过的成交量")
    if days != sorted(set(days)):
        raise Rejected("invalid", "日线日期乱序或重复")
    if request.expected_sessions is not None:
        if tuple(days) != request.expected_sessions:
            raise Rejected("incomplete", "交易日不完整或包含非交易日")
    return days


def _bar_diagnostics(req, rows, exc):
    """Count individually valid sessions only. Never return the partial series."""
    sessions = req.expected_sessions
    if not sessions or req.market!="CN":
        return None
    expected = set(sessions)
    seen, valid = set(), set()
    for row in rows:
        day = parse_day(row.get("date",row.get("trade_date")))
        if day not in expected or day in seen:
            valid.discard(day)
            continue
        seen.add(day)
        try:
            _validate_bars(replace(req,expected_sessions=(day,)),[row])
        except Rejected:
            continue
        if all(row.get(field) is not None for field in req.required_fields):
            valid.add(day)
    if len(valid)==len(sessions):
        # Ordering and extra, unrelated rows compromise the series as a whole.
        return None
    return {"expected":len(sessions),"accepted":len(valid),
            "rejected":len(sessions)-len(valid),"reason":str(exc)}


def check_response(response, req, adapter):
    if (not isinstance(response,DataResponse) or response.provider_id != adapter
            or response.capability != req.capability or response.asset_class != req.asset_class
            or (req.symbol and response.symbol != req.symbol)
            or not isinstance(response.records,list) or any(not isinstance(r,dict) for r in response.records)
            or response.cache_hit):
        raise Rejected("invalid", "数据来源、证券或口径不符")
    if req.capability in (*BARS,"intraday_ohlcv") and response.adjustment != req.adjustment:
        raise Rejected("invalid","响应复权口径不符")
    if response.raw_meta.get("complete") is False:
        raise Rejected("incomplete", "分页未完成")
    if req.as_of:
        select(response,req)
    if req.requires_volume_verified and not (response.volume_verified is True
            and response.volume_unit not in ("","unknown") and response.volume_unit_evidence):
        raise Rejected("invalid", "成交量单位缺少核验证据")
    if req.capability == "announcements":
        from .disclosures import requested_window, select_disclosures
        start, end = requested_window(req)
        select_disclosures(response.records,req.symbol,start,end)
    if not response.records and req.capability in BARS + ("quote_snapshot","financial_summary"):
        raise Rejected("empty", "没有记录")
    if req.capability == "quote_snapshot" and req.params.get("normalized"):
        expected = req.params["codes"]
        codes = [r.get("code") for r in response.records]
        if sorted(codes) != sorted(expected):
            raise Rejected("incomplete","快照未覆盖请求的全部证券")
        for row in response.records:
            if row.get("source") != req.upstream or not _number(row.get("price")) or row["price"] <= 0:
                raise Rejected("invalid","报价的来源或价格不符")
            if req.market == "CN" and req.asset_class in ("a_share","etf"):
                _check_mainland_quote(row)
    try:
        for row in response.records:
            if any(row.get(k) is None for k in req.required_fields):
                raise Rejected("invalid", "缺少必要字段")
        days = _validate_bars(req,response.records) if req.capability in BARS else []
    except Rejected as exc:
        if req.capability in BARS:
            exc.quality = _bar_diagnostics(req,response.records,exc)
        raise
    if req.market in ("BSE", "HKEX") and req.capability in ("daily_ohlcv", "quote_snapshot"):
        from .listed_sessions import ZONES
        currency = "HKD" if req.market == "HKEX" and (req.symbol or "").startswith("0") else "CNY"
        expected = {"market": req.market, "code": req.symbol, "instrument_key": f"{req.market}:{req.symbol}",
                    "currency": currency, "adjustment": "none", "source": req.upstream, "price_unit": currency + "/share"}
        if (response.currency != currency or response.timezone != ZONES[req.market] or req.adjustment != "none"
                or any(row.get(k) != v for row in response.records for k,v in expected.items())):
            raise Rejected("invalid", "京港行情的代码、币种或口径不符")
        if days and (req.strict_window or req.expected_sessions or req.required_fields) and (
                response.raw_meta.get("session_complete") is not True
                or any(row.get("session_complete") is not True for row in response.records)
                or req.market == "HKEX" and (req.strict_window or set(req.required_fields) & {"high", "low"})):
            raise Rejected("incomplete", "当日数据或全日区间尚未核实")
    response.coverage = {"accepted": len(response.records),
                         "complete": True if req.expected_sessions else response.raw_meta.get("complete"),
                         "first": days[0] if days else None, "last": days[-1] if days else None}
    if days and req.market in ("BSE", "HKEX"):
        response.coverage["complete"] = response.raw_meta.get("session_complete") is True
