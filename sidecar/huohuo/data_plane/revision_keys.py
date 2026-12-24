"""Only attested security identities and actual trading sessions, never a second price series."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re

from .providers.common import parse_day

SERIES = ("daily_ohlcv", "hk_quote")
QUOTE_TYPES = (*SERIES, "quote_snapshot", "market_scan")
FIELDS = ("volume", "close", "open", "high", "low", "amount", "price", "volume_ratio",
          "pct_change", "turnover", "previous_close")


def _session(row):
    day = parse_day(row.get("date") or row.get("trade_date"))
    if day:
        return day
    # observed_at and fetched_at are not the time of a quote. All supported
    # equity venues currently trade in UTC+8, including the Hong Kong counters.
    stamp = row.get("as_of")
    if isinstance(stamp, str) and len(stamp) <= 48:
        try:
            moment = datetime.fromisoformat(stamp)
            if moment.tzinfo:
                return moment.astimezone(timezone(timedelta(hours=8))).date().isoformat()
        except (ValueError, OverflowError):
            pass
    return None


def _observed(row):
    fields = {k for k in FIELDS if row.get(k) not in (None,"","-")}
    if row.get("amount_yi") is not None:
        fields.add("amount")
    return fields


def _series(code, rows, *, summary=()):
    """A fully present field needs no date list. An empty map attests this was checked."""
    dates = set(rows).union(summary)
    columns, sparse = [], {}
    for field in FIELDS:
        present = {d for d,names in rows.items() if field in names}
        if field=="close":
            present.update(summary)
        if present:
            columns.append(field)
            if present != dates:
                sparse[field] = sorted(present)
    result = dict(sessions={code:sorted(dates)},market_fields={code:columns},field_days=sparse)
    if summary:
        result.update(summary_close_days=sorted(summary),display_days=sorted(rows))
    return result


def keys(req, records, *, volume_verified=False):
    """Pair each code with its own days. Do not infer coverage across a suspension."""
    if req.capability not in QUOTE_TYPES or req.asset_class == "index":
        return {}
    days = {}
    unknown = set()
    columns = {}
    series = {}
    for row in records:
        code = row.get("code") or row.get("symbol") or req.symbol
        if not isinstance(code, str) or not re.fullmatch(r"[0-9]{5,6}", code):
            return {}
        day = _session(row)
        dates = days.setdefault(code, set())
        if day:
            dates.add(day)
        else:
            unknown.add(code)
        # Only names, never the actual observations. A restricted receipt
        # can omit a column which was present in the original model input.
        names = _observed(row)
        if req.capability=="daily_ohlcv" and not volume_verified:
            # market.governed._technical blanks both of these fields.
            names.difference_update(("volume","amount"))
        columns.setdefault(code,set()).update(names)
        if req.capability in SERIES and day:
            series.setdefault(day,set()).update(names)
    if not days:
        return {}
    if req.capability in SERIES and not unknown and len(days)==1:
        return _series(next(iter(days)),series)
    result = {"sessions": {code: sorted(dates) if code not in unknown else None
                           for code, dates in days.items()}}
    if req.capability=="market_scan":
        metric = {"gainers":"pct_change","limit":"pct_change","turnover":"turnover",
                  "volume_ratio":"volume_ratio","amount":"amount"}.get(req.params.get("kind"))
        if metric:
            result["scan_fields"] = sorted({metric,"amount"} if req.params.get("min_amount_yi") else {metric})
    if req.capability in SERIES or req.params.get("normalized") or req.capability=="market_scan":
        result["market_fields"] = {code: sorted(names) for code,names in columns.items()}
    return result


def _batch_records(data,source,code):
    # Failed, pending and oversized members have no displayed prices. Never
    # pair by position: a batch can interleave other tools or skip a member.
    for item in data.get("records",()):
        if (item.get("query")=="quote_history" and item.get("status")=="ok"
                and item.get("market")==source["market"] and item.get("code")==code
                and item.get("connection_id")==source["connection_id"]
                and item.get("source")==source["upstream"]):
            yield from item.get("records",())


def history_projection(ledger,principal,source,data,*,batch=False,summary_dates=()):
    """Restrict an already authorized series to the rows that survived the tool's limit.

    The original version still identifies the provider response. An admitted
    projection changes only its lookup metadata, never the exportable fields.
    """
    sessions = source.get("sessions") or {}
    if len(sessions)!=1:
        return source
    code = next(iter(sessions))
    if source["capability"] in SERIES and sessions[code]:
        allowed = set(sessions[code])
        records = _batch_records(data,source,code) if batch else data.get("records",())
        rows = {}
        for row in records:
            if isinstance(row,dict) and row.get("code",code)==code and (day:=_session(row)) in allowed:
                rows.setdefault(day,set()).update(_observed(row))
        summary = {parse_day(d) for d in summary_dates} & allowed if source["capability"]=="hk_quote" else set()
        updated = dict(source,**_series(code,rows,summary=summary))
    elif source["capability"]=="quote_snapshot" and isinstance(data.get("reference"),dict):
        available = [k for k in FIELDS if data["reference"].get(k) is not None]
        updated = dict(source,market_fields={code:available})
    else:
        return source
    if source != updated:
        ledger.adopt(principal,updated)
    return updated
