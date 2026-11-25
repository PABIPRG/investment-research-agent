from __future__ import annotations

import hashlib
import urllib.parse
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from .contracts import canonical, scope as validate_scope
from .market.contracts import source_time

EASTMONEY_QUOTE_URL = "https://push2.eastmoney.com/api/qt/ulist.np/get"
SINA_QUOTE_URL = "https://hq.sinajs.cn/list="
SINA_SOURCE_URL = "https://finance.sina.com.cn/"


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def number(value):
    try:
        n = Decimal(str(value))
        return n if n.is_finite() else None
    except (InvalidOperation, ValueError):
        return None


def _sina_symbol(scope):
    code = scope["entity_id"].rsplit(":", 1)[1]
    return ("sh" if scope["exchange"] == "SSE" else "sz") + code


def _eastmoney_has_prices(raw, code):
    if not isinstance(raw, dict) or raw.get("rc", 0) != 0 or not isinstance(raw.get("data"), dict):
        return False
    rows = raw["data"].get("diff")
    if not isinstance(rows, list):
        return False
    row = next((r for r in rows if isinstance(r, dict) and r.get("f12") == code), None)
    if row is None:
        return False
    price, previous = number(row.get("f2")), number(row.get("f18"))
    return price is not None and previous is not None and price > 0 and previous > 0


def _parse_sina_line(line, expected_symbol):
    if not isinstance(line, str):
        return "invalid", None
    prefix, sep, payload = line.strip().partition('="')
    tag = prefix.removeprefix("var ").strip()
    if sep != '="' or tag != "hq_str_" + expected_symbol:
        return "invalid", None
    body = payload.rstrip('";')
    if not body:
        return "empty", None
    fields = body.split(",")
    if len(fields) < 32:
        return "invalid", None
    return "ok", fields


def fetch_snapshot(scope):
    """首选东方财富单标的快照（带瞬时重连），失败或缺价时降级新浪财经，不启动 Agent。"""
    from .market.http import log_source_failure, read, read_json

    code = scope["entity_id"].rsplit(":", 1)[1]
    secid = ("1." if scope["exchange"] == "SSE" else "0.") + code
    params = {"secids": secid, "fltt": "2", "invt": "2", "fields": "f2,f3,f12,f14,f18,f124"}
    eastmoney_url = EASTMONEY_QUOTE_URL + "?" + urllib.parse.urlencode(params)
    partial_eastmoney = None
    eastmoney_exc = None
    try:
        raw = read_json(EASTMONEY_QUOTE_URL, params, retry_timeouts=True)
        if _eastmoney_has_prices(raw, code):
            return raw, eastmoney_url
        partial_eastmoney = (raw, eastmoney_url)
    except Exception as exc:
        eastmoney_exc = exc
        log_source_failure("东方财富单次报价", exc)

    symbol = _sina_symbol(scope)
    try:
        text = read(SINA_QUOTE_URL + symbol, encoding="gbk", referer="https://finance.sina.com.cn", retry_timeouts=True)
        matched = next(
            (line.strip() for line in text.splitlines() if line.strip().removeprefix("var ").strip().startswith(f'hq_str_{symbol}="')),
            None,
        )
        if matched is None:
            raise ValueError("invalid sina quote response")
        state, fields = _parse_sina_line(matched, symbol)
        sina_raw = {"provider": "sina", "symbol": symbol, "line": matched}
        if state == "ok":
            price, previous = number(fields[3]), number(fields[2])
            if price is not None and previous is not None and price > 0 and previous > 0:
                return sina_raw, SINA_SOURCE_URL
        if partial_eastmoney is not None:
            return partial_eastmoney
        return sina_raw, SINA_SOURCE_URL
    except Exception as exc:
        log_source_failure("新浪单次报价", exc)
        if partial_eastmoney is not None:
            return partial_eastmoney
        if eastmoney_exc is not None:
            raise eastmoney_exc
        raise


def _finish_quote(base, raw, url, *, source, name, price, previous, as_of):
    document = {
        **base,
        "source": source,
        "source_url": url,
        "source_hash": hashlib.sha256(canonical(raw).encode()).hexdigest(),
        "raw": raw,
    }
    if price is None or previous is None or price <= 0 or previous <= 0:
        return {**document, "status": "unavailable", "reason": "required_prices_missing"}
    if as_of is None:
        document["limitations"].append("来源未提供可用报价时间，不能认定为当前实时行情")
    document["limitations"].append("一次报价快照不代表持续监测，不用于交易执行或完整投资判断")
    return {
        **document,
        "status": "ok",
        "data_as_of": as_of,
        "values": {
            "name": name,
            "price": str(price),
            "previous_close": str(previous),
            "change": str(price - previous),
            "change_percent": str(((price - previous) / previous * 100).quantize(Decimal("0.0001"))),
            "currency": "CNY",
            "price_unit": "CNY/share",
            "period": "source_quote_vs_previous_close",
        },
    }


def snapshot(scope, loader=fetch_snapshot):
    scope = validate_scope(scope)
    observed_at = utc_now()
    code = scope["entity_id"].rsplit(":", 1)[1]
    base = {
        "schema_version": 1,
        "scope": scope,
        "observed_at": observed_at,
        "method": "quote_delta_v1",
        "source": "eastmoney",
        "limitations": [],
    }
    try:
        raw, url = loader(scope)
        if isinstance(raw, dict) and raw.get("provider") == "sina":
            sina_base = {**base, "source": "sina"}
            expected_symbol = _sina_symbol(scope)
            if set(raw) != {"provider", "symbol", "line"} or raw.get("symbol") != expected_symbol:
                return {
                    **sina_base,
                    "status": "error",
                    "reason": "provider_rejected_or_malformed",
                    "source_url": url,
                    "source_hash": hashlib.sha256(canonical(raw).encode()).hexdigest(),
                    "raw": raw,
                }
            state, fields = _parse_sina_line(raw.get("line"), expected_symbol)
            if state == "empty":
                return {**sina_base, "status": "empty", "reason": "security_not_in_response", "source_url": url}
            if state != "ok":
                return {
                    **sina_base,
                    "status": "error",
                    "reason": "unexpected_provider_schema",
                    "source_url": url,
                    "source_hash": hashlib.sha256(canonical(raw).encode()).hexdigest(),
                    "raw": raw,
                }
            stamp = source_time(fields[30] + " " + fields[31])
            as_of = datetime.fromisoformat(stamp).astimezone(timezone.utc).isoformat() if stamp else None
            return _finish_quote(
                sina_base,
                raw,
                url,
                source="sina",
                name=fields[0] or code,
                price=number(fields[3]),
                previous=number(fields[2]),
                as_of=as_of,
            )

        if not isinstance(raw, dict) or raw.get("rc", 0) != 0 or not isinstance(raw.get("data"), dict):
            return {
                **base,
                "status": "error",
                "reason": "provider_rejected_or_malformed",
                "source_url": url,
                "source_hash": hashlib.sha256(canonical(raw).encode()).hexdigest(),
                "raw": raw,
            }
        rows = raw["data"].get("diff")
        if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
            return {
                **base,
                "status": "error",
                "reason": "unexpected_provider_schema",
                "source_url": url,
                "source_hash": hashlib.sha256(canonical(raw).encode()).hexdigest(),
                "raw": raw,
            }
        row = next((r for r in rows if r.get("f12") == code), None)
        if row is None:
            return {**base, "status": "empty", "reason": "security_not_in_response", "source_url": url}
        timestamp = number(row.get("f124"))
        as_of = datetime.fromtimestamp(float(timestamp), timezone.utc).isoformat() if timestamp and timestamp > 0 else None
        return _finish_quote(
            base,
            raw,
            url,
            source="eastmoney",
            name=row.get("f14"),
            price=number(row.get("f2")),
            previous=number(row.get("f18")),
            as_of=as_of,
        )
    except Exception as exc:
        return {**base, "status": "error", "reason": "provider_failed", "error_type": type(exc).__name__}
