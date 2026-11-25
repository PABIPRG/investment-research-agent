"""有限日线资料和迁入的技术指标；不形成交易建议。"""
from collections import deque
from datetime import date, datetime, timedelta
from time import monotonic

from .contracts import CN, envelope, number, source_time
from .baostock_daily import fetch_daily as baostock
from .http import read_json
from .quotes import secid


def eastmoney(code, lookback):
    today = datetime.now(CN).date()
    raw = read_json("https://push2his.eastmoney.com/api/qt/stock/kline/get", {
        "secid": secid(code), "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61", "klt": "101", "fqt": "1",
        "beg": (today - timedelta(days=lookback * 2 + 20)).strftime("%Y%m%d"), "end": today.strftime("%Y%m%d"),
    }, timeout=(2, 3))
    if not isinstance(raw, dict) or raw.get("rc", 0) != 0 or not isinstance(raw.get("data"), dict):
        raise ValueError("invalid kline response")
    lines = raw["data"].get("klines")
    if not isinstance(lines, list):
        raise ValueError("missing klines")
    out = []
    for line in lines[-lookback:]:
        fields = line.split(",")
        if len(fields) >= 7:
            volume = number(fields[5])
            out.append({"date": fields[0], "open": number(fields[1]), "close": number(fields[2]), "high": number(fields[3]),
                        "low": number(fields[4]), "volume": volume * 100 if volume is not None else None, "amount": number(fields[6])})
    return out


def sina(code, lookback):
    raw = read_json("https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData", {
        "symbol": ("sh" if code.startswith("6") else "sz") + code, "scale": "240", "ma": "no", "datalen": str(lookback),
    }, timeout=(2, 3))
    if not isinstance(raw, list):
        raise ValueError("invalid sina kline response")
    return [{"date": str(r.get("day", ""))[:10], **{key: number(r.get(key)) for key in ("open", "close", "high", "low", "volume")},
             "amount": None} for r in raw[-lookback:] if isinstance(r, dict)]


_INDICATOR_WINDOWS = {
    "ma5": 5, "ma10": 10, "ma20": 20, "ma60": 60,
    "macd": 36, "rsi14": 15, "kdj": 9, "boll": 20,
    "support_resistance": 60, "pattern": 25,
}


def _daily_rows(raw, lookback, reference_date=None):
    """Brief windows never bridge malformed OHLC; later dates are intentional trims."""
    rows, invalid_dates = {}, []
    invalid, trimmed, unknown_date = 0, 0, False
    cutoff = reference_date or datetime.now(CN).date()
    for item in raw:
        try:
            day = datetime.strptime(item["date"], "%Y-%m-%d").date()
        except (TypeError, ValueError, KeyError):
            invalid += 1
            unknown_date = True
            continue
        if day > cutoff and reference_date is not None:
            trimmed += 1
            continue
        row = {"date": item["date"], **{key: number(item.get(key))
               for key in ("open", "high", "low", "close", "volume", "amount")}}
        for key in ("volume", "amount"):
            if row[key] is not None and row[key] < 0:
                row[key] = None
        valid = (day <= cutoff and all(row[key] is not None and row[key] > 0
                 for key in ("open", "high", "low", "close")))
        valid = valid and row["high"] >= max(row["open"], row["close"], row["low"]) and row["low"] <= min(row["open"], row["close"])
        if not valid:
            invalid += 1
            invalid_dates.append(day.isoformat())
            continue
        if reference_date is not None and row["date"] in rows:
            invalid += 1
            invalid_dates.append(row["date"])
        rows[row["date"]] = row
    ordered = sorted(rows.values(), key=lambda row: row["date"])
    if reference_date is not None:
        if unknown_date:
            ordered = []
        elif invalid_dates:
            ordered = [row for row in ordered if row["date"] > max(invalid_dates)]
    return ordered[-lookback:], invalid, trimmed


def _indicator_gaps(rows, reference_date):
    gaps = {}
    current = bool(rows) and rows[-1]["date"] == reference_date.isoformat()
    for name, required in _INDICATOR_WINDOWS.items():
        reason = None
        if not current:
            reason = "reference_date_missing"
        elif len(rows) < required:
            reason = "history_insufficient"
        elif name == "pattern":
            volumes = [row["volume"] for row in rows[-5:]]
            if any(value is None for value in volumes) or sum(volumes) <= 0:
                reason = "volume_missing"
        if reason:
            gaps[name] = {"reason": reason, "required_bars": required, "available_bars": len(rows)}
    return gaps


def _technical_result(code, lookback, rows, source, adjustment, warnings, complete, reference_date=None):
    import pandas as pd
    from .indicators import compute_indicators, summarize

    if not rows and reference_date is None:
        return envelope(source, {"code": code, "bars": [], "indicators": {}, "summary": []},
                        status="unavailable", complete=False, warnings=warnings)
    indicators = compute_indicators(pd.DataFrame(rows)) if rows else {}
    through = rows[-1]["date"] if rows else None
    data = {"code": code, "bars": rows, "through": through, "lookback": lookback, "adjustment": adjustment,
            "indicators": indicators, "time_precision": "date",
            "transport": "plain_tcp_public" if source == "baostock" else "https",
            "units": {"open": "CNY/share", "close": "CNY/share", "high": "CNY/share", "low": "CNY/share", "volume": "share", "amount": "CNY"}}
    if reference_date is not None:
        gaps = _indicator_gaps(rows, reference_date)
        data.update(reference_date=reference_date.isoformat(), indicator_gaps=gaps)
        if indicators:
            for name in gaps:
                if name.startswith("ma") and name != "macd":
                    indicators["ma"][name] = None
                    indicators["ma"]["trend"] = "数据不足"
                else:
                    group = "rsi" if name == "rsi14" else name
                    indicators[group] = {key: None for key in indicators[group]}
            # The inherited position uses daily high, so it is not a closing-price position.
            indicators["support_resistance"]["pos"] = None
        if through != reference_date.isoformat():
            warnings.append(f"缺少 {reference_date.isoformat()} 完整日线；技术资料截至 {through or '未知日期'}")
        if gaps:
            complete = False
    summary = summarize(indicators)
    if reference_date is not None:
        summary = [line.replace("（区间位置 None）", "") for line in summary]
        summary = [line for line in summary if "None" not in line]
    data["summary"] = summary
    return envelope(source, data, as_of=source_time(through + " 00:00:00") if through else None,
                    status="ok" if rows else "unavailable", complete=complete, warnings=warnings)


def _read_technical_source(request):
    readers = {"eastmoney": eastmoney, "baostock": baostock, "sina": sina}
    return readers[request["source"]](request["code"], request["lookback"])


def _brief_technical(request, reference_date, deadline):
    code, lookback = request["code"], request["lookback"]
    today = datetime.now(CN).date()
    if type(reference_date) is not date or reference_date > today:
        raise ValueError("technical reference_date must be a completed calendar date")
    fetch_lookback = min(250, lookback + (today - reference_date).days)
    # Return a saved partial before the outer section deadline can discard it.
    source_deadline = deadline - 2 if deadline is not None else None
    warnings, best, best_rank, sources = [], None, None, []
    timed_out = False

    def annotated(result):
        result["data"]["sources"] = sources
        if result["status"] == "unavailable" and timed_out:
            result["data"]["failure_reason"] = "timeout"
        return result
    providers = (("eastmoney", "qfq", eastmoney), ("baostock", "qfq", baostock), ("sina", "unadjusted", sina))
    for source, adjustment, fetch in providers:
        if source_deadline is not None and monotonic() >= source_deadline:
            timed_out = True
            warnings.append("技术资料查询达到本次时限，保留已取得的指标")
            break
        try:
            if source_deadline is None:
                raw = fetch(code, fetch_lookback)
            else:
                from .source_jobs import run_sources
                pending = deque([(source, {"source": source, "code": code, "lookback": fetch_lookback})])
                results = dict(run_sources(pending, _read_technical_source,
                               deadline=min(source_deadline, monotonic() + 7), capacity=1))
                raw = results[source]
                if isinstance(raw, dict) and raw.get("source_error"):
                    sources.append({"source": source, "status": "unavailable", "reason": raw["source_error"]})
                    timed_out = timed_out or raw["source_error"] == "timeout"
                    continue
            rows, invalid, trimmed = _daily_rows(raw, lookback, reference_date)
        except Exception:
            sources.append({"source": source, "status": "unavailable", "reason": "unavailable"})
            continue
        sources.append({"source": source, "status": "ok" if rows else "empty", "bars": len(rows),
                        "through": rows[-1]["date"] if rows else None})
        if not rows:
            continue
        gaps = _indicator_gaps(rows, reference_date)
        current = rows[-1]["date"] == reference_date.isoformat()
        available = len(_INDICATOR_WINDOWS) - len(gaps)
        # Match the reference day before preferring an adjusted, usable history.
        rank = (current, available > 0, adjustment == "qfq", available, len(rows))
        if best_rank is None or rank > best_rank:
            best, best_rank = (source, adjustment, rows, invalid, trimmed), rank
        expected = {name for name, required in _INDICATOR_WINDOWS.items() if required <= lookback}
        if adjustment == "qfq" and current and not (expected & gaps.keys()):
            break
    if best is None:
        return annotated(_technical_result(code, lookback, [], "unavailable", None,
                                 warnings + ["本次未取得可核对的技术日线资料"], False, reference_date))
    source, adjustment, rows, invalid, trimmed = best
    if invalid:
        warnings.append("已排除无效日期或 OHLC 行，仅使用其后可核对的日线窗口")
    if trimmed:
        warnings.append(f"按本次基准日已剔除 {trimmed} 条较晚日线")
    if source == "sina":
        warnings.append("前复权来源不可用，采用新浪未复权日线；不可与前复权基准直接比较，成交额保持未知")
    if source == "baostock":
        warnings.append("Baostock 为匿名公共明文 TCP 来源，非 TLS；仅发送公开证券代码和日期，不传用户凭据")
    complete = (len(rows) == lookback and not invalid and adjustment == "qfq"
                and all(row["volume"] is not None and row["amount"] is not None for row in rows))
    return annotated(_technical_result(code, lookback, rows, source, adjustment, warnings, complete, reference_date))


def fetch_technical(request, *, reference_date: date | None = None, deadline: float | None = None):
    if reference_date is not None:
        return _brief_technical(request, reference_date, deadline)

    code, lookback = request["code"], request["lookback"]
    warnings = ["技术指标描述历史量价，不构成买卖建议；最新日线可能尚未收盘"]
    raw, source, adjustment = [], "eastmoney", "qfq"
    for source, adjustment, fetch in (("eastmoney", "qfq", eastmoney), ("sina", "unadjusted", sina), ("baostock", "qfq", baostock)):
        if deadline is not None and monotonic() >= deadline:
            warnings.append("技术资料查询达到本次时限")
            break
        try:
            raw = fetch(code, lookback)
        except Exception:
            raw = []
        if raw:
            break
        warnings.append(f"{source} 日线暂不可用或为空，尝试后续公开来源")
    if source == "sina" and raw:
        warnings.append("前复权来源不可用，新浪返回未复权日线；不可与前复权基准直接比较，成交额保持未知")
    if source == "baostock":
        warnings.append("Baostock 为匿名公共明文 TCP 来源，非 TLS；仅发送公开证券代码和日期，不传用户凭据")
    rows, _, _ = _daily_rows(raw, lookback)
    complete = (len(rows) == lookback and len(raw) == len(rows) and adjustment == "qfq"
                and all(row["volume"] is not None and row["amount"] is not None for row in rows))
    if any(row["volume"] is None for row in rows):
        warnings.append("部分日线成交量未知，量价指标不能作为完整证据")
    if len(rows) != len(raw):
        warnings.append("已排除无效日期或 OHLC 行，结果不完整")
    if len(rows) < lookback:
        warnings.append(f"请求 {lookback} 根日线，仅取得 {len(rows)} 根；窗口不足的指标保持未知")
    return _technical_result(code, lookback, rows, source, adjustment, warnings, complete)
