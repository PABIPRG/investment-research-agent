"""Tencent single-counter reference quotes and unadjusted day bars for BSE and HKEX."""
from datetime import date, datetime, timedelta
import math
import re
from zoneinfo import ZoneInfo

from ..contracts import ContractMismatchError, DataResponse
from ..listed_sessions import ZONES, closed_bar, expected, trading_day
from .listed_http import read as _read

_HISTORY = "https://web.ifzq.gtimg.cn/appstock/app/newfqkline/get"
_QUOTE = "https://qt.gtimg.cn/q="


def _price(value):
    number = float(value)
    if isinstance(value, bool) or not math.isfinite(number) or number <= 0:
        raise ContractMismatchError("行情价格无效")
    return number


def _quote(fields, identity, zone):
    hk = identity["market"] == "HKEX"
    if (not isinstance(fields, list) or len(fields) <= (75 if hk else 82)
            or fields[0] != ("100" if hk else "62") or fields[2] != identity["code"]
            or fields[75 if hk else 82] != identity["currency"]):
        raise ContractMismatchError("行情的市场、代码或交易币种不符")
    stamp = datetime.strptime(fields[30], "%Y/%m/%d %H:%M:%S" if hk else "%Y%m%d%H%M%S").replace(tzinfo=zone)
    return _price(fields[3]), stamp


def _snapshot(symbol, identity, now):
    text = _read(_QUOTE + symbol, encoding="gb18030")
    match = re.fullmatch(r'v_' + symbol + r'="([^"]+)";', text.strip())
    if not match:
        raise ContractMismatchError("报价与指定柜台不符")
    price, stamp = _quote(match[1].split("~"), identity, now.tzinfo)
    if stamp > now or trading_day(identity["market"], stamp.date()) is False:
        raise ContractMismatchError("报价时点待核实")
    return {**identity, "price_type": "reference", "as_of": stamp.isoformat(), "price": price}


def _history(symbol, identity, start, end, now):
    market = identity["market"]
    records = []
    cursor = start
    while cursor <= end:
        # This endpoint can return earlier rows to fill the requested count.
        # Non-overlapping windows each fit on one page, even on a calendar-day basis.
        last = min(end, cursor + timedelta(days=599))
        payload = _read(_HISTORY, {"param": f"{symbol},day,{cursor},{last},640,"})
        if payload.get("code") != 0:
            raise ContractMismatchError("日线请求被拒绝")
        data = payload["data"][symbol]
        price, stamp = _quote(data["qt"][symbol], identity, now.tzinfo)
        for row in data["day"]:
            day = date.fromisoformat(row[0])
            if not cursor <= day <= last:
                continue
            if day > now.date() or trading_day(market, day) is False:
                raise ContractMismatchError("返回了非交易日或未来的日线")
            opening, close, high, low = [_price(v) for v in row[1:5]]
            if high < low or not low <= opening <= high:
                raise ContractMismatchError("开盘价或日内区间异常")
            if not low <= close <= high:
                if market != "HKEX":
                    raise ContractMismatchError("收盘价超出当日区间")
                # The auction close may not belong to the provider's intraday extrema.
                high = low = None
            records.append({**identity, "date": day.isoformat(), "open": opening, "close": close,
                            "high": high, "low": low, "volume": None,
                            "range_basis": "intraday" if market == "HKEX" else "day",
                            "session_complete": closed_bar(market, day, now, stamp, price == close)})
        cursor = last + timedelta(days=1)
    return records


def fetch(meta, req):
    code, market = req.symbol, req.market
    hk = market == "HKEX"
    if (req.upstream != "tencent" or req.adjustment != "none" or req.requested_at is None
            or req.asset_class != ("hk_stock" if hk else "a_share")
            or not re.fullmatch(r"[08][0-9]{4}" if hk else r"920[0-9]{3}", code or "")):
        raise ContractMismatchError("京港行情的代码、资产类别或口径无效")
    now = datetime.fromtimestamp(req.requested_at, ZoneInfo(ZONES[market]))
    symbol = ("hk" if hk else "bj") + code
    currency = "HKD" if hk and code.startswith("0") else "CNY"
    identity = {"market": market, "code": code, "instrument_key": f"{market}:{code}",
                "currency": currency, "price_unit": currency + "/share", "source": "tencent",
                "adjustment": "none"}
    warnings, raw = [], {}
    if req.capability == "quote_snapshot":
        records = [_snapshot(symbol, identity, now)]
        warnings.append("仅供研究参考，请按来源时间判断新鲜度。")
    elif req.capability == "daily_ohlcv":
        start, end = date.fromisoformat(req.start_date), date.fromisoformat(req.end_date)
        if not 0 <= (end - start).days <= 3660:
            raise ContractMismatchError("日线区间无效")
        records = _history(symbol, identity, start, end, now)
        sessions = expected(market, start, end)
        complete = (sessions == [r["date"] for r in records] and all(r["session_complete"] for r in records))
        raw.update(session_complete=complete, calendar_known=sessions is not None)
        warnings.append("成交量单位待核实，未采用成交量。")
        if hk:
            warnings.append("日内高低价不保证包含收市竞价。收盘价超出日内区间时已略去高低价。")
        if not complete:
            warnings.append("交易日未收齐、交易日历待核实或收盘值尚待确认，仅供参考。")
    else:
        raise ContractMismatchError("未开放此行情能力")
    return DataResponse(meta.provider_id, meta.tier, req.capability, records, symbol=code,
                        asset_class=req.asset_class, currency=currency, timezone=ZONES[market],
                        source_endpoint="tencent:" + req.capability, observed_at=now.isoformat(),
                        warnings=warnings, raw_meta=raw)
