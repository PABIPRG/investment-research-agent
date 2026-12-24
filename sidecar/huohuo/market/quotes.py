"""迁用旧 market-watch 的东财批量报价和新浪降级；统一成交量为股。"""
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from datetime import datetime, time, timedelta

from ..index_quotes import BY_CODE
from .baostock_daily import fetch_daily as baostock_daily, fetch_many as baostock_many
from .contracts import CN, UNITS, envelope, latest_time, number, security_code, source_time, utc_now
from .http import DELAYED_QUOTE, SourceReadError, log_source_failure, read, read_json

FIELDS = "f2,f3,f5,f6,f8,f10,f12,f13,f14,f18,f124"
INDICES = {code: route.secid for code, route in BY_CODE.items()}
INDEX_NAMES = {code: route.name for code, route in BY_CODE.items()}
TENCENT_QUOTE = "https://qt.gtimg.cn/q="
CLOSE_METRICS = (("volume_ratio", "量比"), ("turnover", "换手率"))


def secid(code):
    return ("1." if code.startswith(("5", "6")) else "0.") + code


def exchange_metadata(code, exchange, *, fetched_at=None):
    return {'instrument_key': f'{exchange}:{code}' if exchange in ('SSE', 'SZSE') else None,
            'price_type': 'exchange_last', 'adjustment': 'none', 'currency': 'CNY',
            'unit': '份' if code.startswith(('5', '15')) else '股',
            'fetched_at': fetched_at or utc_now()}


def parse_eastmoney(row, *, index=False):
    code = str(row.get("f12", ""))
    if len(code) != 6 or not code.isdigit():
        return None
    # f13=0 is also used for Beijing stocks. This adapter can only attest
    # Shanghai/Shenzhen quotes; do not relabel Beijing as Shenzhen.
    if not index and code.startswith(('92', '43', '83', '87', '88')):
        return None
    amount, volume, price = number(row.get("f6")), number(row.get("f5")), number(row.get("f2"))
    as_of = source_time(row.get("f124"))
    units = dict(UNITS)
    if index:
        symbol = f"{row.get('f13')}.{code}"
        if code not in BY_CODE or symbol != BY_CODE[code].secid:
            return None
        identity = dict(index_id=BY_CODE[code].entity_id, source_symbol=symbol)
        units.update(price="point", previous_close="point", volume="source_lot")
    else:
        identity = exchange_metadata(code, {'1':'SSE', '0':'SZSE'}.get(str(row.get('f13'))))
    return {**identity,
            "code": code, "name": str(row.get("f14") or code), "price": price if price and price > 0 else None,
            "previous_close": number(row.get("f18")), "pct_change": number(row.get("f3")),
            "volume_ratio": number(row.get("f10")), "turnover": number(row.get("f8")),
            "amount_yi": amount / 1e8 if amount is not None else None,
            "volume": volume * (1 if index else 100) if volume is not None else None,
            "source": "eastmoney", "source_url": "https://quote.eastmoney.com/", "units": units,
            "as_of": as_of, "time_known": bool(as_of), "observed_at": utc_now()}


def eastmoney(codes, *, indices=False, closing_reference=False):
    params = {
        "secids": ",".join(INDICES[c] if indices else secid(c) for c in codes),
        "fltt": "2", "invt": "2", "fields": FIELDS,
    }
    delayed = False
    try:
        raw = read_json("https://push2.eastmoney.com/api/qt/ulist.np/get", params, retry_timeouts=True)
    except SourceReadError as exc:
        if not closing_reference or not exc.delayed_quote:
            raise
        log_source_failure("东方财富报价", exc)
        # 仅盘后采用一个已核验目标；不跟随任意 Location，不重试延迟补源。
        raw = read_json(DELAYED_QUOTE, params, timeout=(1, 1.5), retry_connections=False)
        delayed = True
    if not isinstance(raw, dict) or raw.get("rc", 0) != 0 or not isinstance(raw.get("data"), dict):
        raise ValueError("invalid eastmoney quote response")
    rows = raw["data"].get("diff")
    if not isinstance(rows, (list, dict)):
        raise ValueError("missing quote rows")
    rows = rows.values() if isinstance(rows, dict) else rows
    parsed = [item for row in rows if isinstance(row, dict) and (item := parse_eastmoney(row, index=indices)) and item["code"] in codes]
    if delayed:
        for row in parsed:
            row.update(source="eastmoney_delayed", source_url=DELAYED_QUOTE, delayed=True)
    return parsed


def sina(codes, *, indices=False):
    symbols = [("sh" if (INDICES[c][0] == "1" if indices else c.startswith(("5", "6"))) else "sz") + c for c in codes]
    raw = read("https://hq.sinajs.cn/list=" + ",".join(symbols), encoding="gbk",
               referer="https://finance.sina.com.cn", retry_timeouts=True)
    out = []
    for line in raw.splitlines():
        symbol, sep, payload = line.partition('="')
        source_symbol = symbol.strip().removeprefix("var ").removeprefix("hq_str_")
        code = source_symbol[2:]
        if not sep or code not in codes:
            continue
        if indices and (source_symbol != BY_CODE[code].symbol or
                        symbol.strip() not in ("var hq_str_" + source_symbol, "hq_str_" + source_symbol)):
            continue
        fields = payload.rstrip('";').split(",")
        if len(fields) < 32:
            continue
        price, previous = number(fields[3]), number(fields[2])
        amount = number(fields[9])
        stamp = source_time(fields[30] + " " + fields[31])
        units = dict(UNITS)
        if indices:
            units.update(price="point", previous_close="point", volume="source_volume")
        # 停牌/盘前 price=0 不伪装成前收盘的当前价。
        price = price if price and price > 0 else None
        identity = (dict(index_id=BY_CODE[code].entity_id, source_symbol=source_symbol) if indices else
                    exchange_metadata(code, {'sh':'SSE','sz':'SZSE'}.get(source_symbol[:2])))
        out.append({**identity,
                    "code": code, "name": fields[0], "price": price, "previous_close": previous,
                    "pct_change": round((price / previous - 1) * 100, 4) if price and previous and previous > 0 else None,
                    "volume_ratio": None, "turnover": None, "amount_yi": amount / 1e8 if amount is not None else None,
                    "volume": number(fields[8]), "source": "sina", "source_url": "https://finance.sina.com.cn/",
                    "units": units, "as_of": stamp, "time_known": bool(stamp), "observed_at": utc_now()})
    if not out and "hq_str_" not in raw:
        raise ValueError("invalid sina quote response")
    return out


def tencent_close_metrics(codes):
    symbols = {("sh" if code.startswith("6") else "sz") + code: code for code in map(security_code, codes)}
    raw = read(TENCENT_QUOTE + ",".join(symbols), encoding="gbk",
               referer="https://stockapp.finance.qq.com/", timeout=(1, 1.5))
    observed_at = utc_now()
    out = {}
    for line in raw.splitlines():
        prefix, sep, payload = line.strip().partition('="')
        symbol = prefix.removeprefix("v_")
        code = symbols.get(symbol)
        fields = payload.rstrip('";').split("~")
        if not sep or prefix != "v_" + symbol or not code or len(fields) < 50 or fields[2] != code:
            continue
        try:
            stamp = datetime.strptime(fields[30], "%Y%m%d%H%M%S") if len(fields[30]) == 14 else None
        except ValueError:
            continue
        if stamp is None:
            continue
        out[code] = {
            "price": number(fields[3]), "previous_close": number(fields[4]),
            "volume_ratio": number(fields[49]), "turnover": number(fields[38]),
            "source": "tencent", "source_url": TENCENT_QUOTE + symbol,
            "as_of": source_time(stamp.isoformat()), "observed_at": observed_at,
        }
    return out


def _close_time(value, cutoff):
    stamp = source_time(value)
    if stamp is None:
        return None
    local = datetime.fromisoformat(stamp).astimezone(CN)
    if local.date() != cutoff.date() or local.time() < time(15) or local > cutoff:
        return None
    return local


def _supplement_close_metrics(rows, closing_at, warnings):
    cutoff = datetime.fromisoformat(closing_at).astimezone(CN)
    candidates = [row for row in rows if _close_time(row.get("as_of"), cutoff)
                  and any(row.get(field) is None for field, _ in CLOSE_METRICS)]
    if not candidates:
        return
    try:
        supplements = tencent_close_metrics([row["code"] for row in candidates])
    except (OSError, ValueError) as exc:
        log_source_failure("腾讯证券盘后补源", exc)
        return
    for row in candidates:
        supplement = supplements.get(row["code"], {})
        stamp = _close_time(supplement.get("as_of"), cutoff)
        if stamp is None or any(supplement.get(field) != row.get(field) or not row.get(field)
                                for field in ("price", "previous_close")):
            continue
        fields = [(field, label) for field, label in CLOSE_METRICS
                  if row.get(field) is None and supplement[field] is not None and supplement[field] >= 0]
        if not fields:
            continue
        provenance = {key: supplement[key] for key in ("source", "source_url", "as_of", "observed_at")}
        row["metric_sources"] = {field: provenance for field, _ in fields}
        row.update({field: supplement[field] for field, _ in fields})
        labels = "、".join(label for _, label in fields)
        warnings.append(f"{row['code']} {labels}来自腾讯证券（北京时间 {stamp:%Y-%m-%d %H:%M:%S}）")


def _unique_index_rows(rows):
    # 同一来源返回多条同码记录时，不能由返回顺序决定用户是否收到提醒。
    counts = Counter(row['code'] for row in rows)
    return [row for row in rows if counts[row['code']] == 1 and row.get('time_known') is True]


def fetch_quotes(codes, *, indices=False, closing_reference=False, closing_at=None):
    """核对所需报价字段；收盘日期和时点由简报准入校验。"""
    warnings, rows = [], []
    try:
        rows = eastmoney(codes, indices=indices, closing_reference=closing_reference)
        if any(row.get("delayed") for row in rows):
            cutoff = datetime.fromisoformat(closing_at or utc_now()).astimezone(CN)
            eligible = [row for row in rows if not row.get("delayed") or (
                _close_time(row.get("as_of"), cutoff) and row.get("price") is not None
                and row["price"] > 0 and row.get("previous_close") is not None
                and row["previous_close"] > 0 and row.get("pct_change") is not None)]
            rows = eligible
    except Exception as exc:
        log_source_failure("东方财富报价", exc)
    if indices and not closing_reference:
        rows = _unique_index_rows(rows)
    present = {r["code"] for r in rows if r.get("price") is not None}
    missing = [code for code in codes if code not in present]
    if missing:
        try:
            fallback = sina(missing, indices=indices)
            if indices and not closing_reference:
                fallback = _unique_index_rows(fallback)
            valid = {r["code"]: r for r in fallback if r["price"] is not None}
            rows = [r for r in rows if r["code"] not in valid] + list(valid.values())
        except Exception as exc:
            log_source_failure("新浪报价", exc)
    by_code = {r["code"]: r for r in rows}
    rows = [by_code[c] for c in codes if c in by_code]
    missing = [c for c in codes if c not in by_code or by_code[c]["price"] is None]
    if missing:
        warnings.append("部分证券缺少有效报价：" + "、".join(missing))
    if any(row.get("delayed") for row in rows):
        warnings.append("采用当日收盘参考，不表示盘中实时行情")
    if closing_reference and not indices:
        if closing_at:
            rows = [dict(row) for row in rows]
            _supplement_close_metrics(rows, closing_at, warnings)
        unknown = [label for field, label in CLOSE_METRICS
                   if any(row.get(field) is None for row in rows)]
        if unknown:
            warnings.append(f"盘后收盘参考：{'、'.join(unknown)}未知")
    elif any(r["source"] == "sina" for r in rows):
        warnings.append("量比与换手率未提供，相关值保持未知")
    complete = not missing and all(r["time_known"] for r in rows)
    if not indices:
        required = ("price", "previous_close", "pct_change") if closing_reference else UNITS
        complete = complete and all(all(r.get(field) is not None for field in required) for r in rows)
    if rows and not complete:
        warnings.append("报价存在字段或来源时间缺口；仅使用身份、时间及单位均可核验的字段")
    source = "+".join(sorted({r["source"] for r in rows})) or "eastmoney+sina"
    return envelope(source, {"items": rows, "requested_codes": codes, "missing_codes": missing},
                    as_of=latest_time(r["as_of"] for r in rows), complete=complete,
                    warnings=warnings, status="ok" if rows else "unavailable")


def is_previous_close(row, today):
    """报价来源时间是否为今天之前的收盘时点（可用于盘前昨收口径）。"""
    stamp = row.get("as_of")
    try:
        when = datetime.fromisoformat(stamp).astimezone(CN)
    except (TypeError, ValueError):
        return False
    return row.get("time_known") is True and when.date() < today and when.time() >= time(15)


def _kline(code, indices, reference_date=None):
    """依次取东财、新浪、Baostock 日线；日期不覆盖时继续回退。"""
    symbol = ("sh" if (INDICES[code][0] == "1" if indices else code.startswith(("5", "6"))) else "sz") + code
    today = datetime.now(CN).date()
    attempts = (
        ("https://push2his.eastmoney.com/api/qt/stock/kline/get", {
            "secid": INDICES[code] if indices else secid(code), "fields1": "f1,f2,f3,f4,f5,f6",
            "fields2": "f51,f52,f53,f54,f55,f56,f57", "klt": "101", "fqt": "0",
            "beg": (today - timedelta(days=20)).strftime("%Y%m%d"), "end": today.strftime("%Y%m%d"),
        }),
        ("https://quotes.sina.cn/cn/api/json_v2.php/CN_MarketDataService.getKLineData", {
            "symbol": symbol, "scale": "240", "ma": "no", "datalen": "5",
        }),
    )
    for source_index, (url, params) in enumerate(attempts):
        try:
            raw = read_json(url, params, timeout=(2, 3), retry_timeouts=True)
        except Exception:
            continue
        if isinstance(raw, dict):
            rows = (raw.get("data") or {}).get("klines") if isinstance(raw.get("data"), dict) else None
        else:
            rows = raw if isinstance(raw, list) else None
        if not isinstance(rows, list):
            continue
        bars = []
        for row in rows:
            if isinstance(row, str):
                fields = row.split(",")
                if len(fields) < 7:
                    continue
                date, close, volume, amount = fields[0], number(fields[2]), number(fields[5]), number(fields[6])
            elif isinstance(row, dict):
                date, close = str(row.get("day", ""))[:10], number(row.get("close"))
                volume, amount = number(row.get("volume")), None
            else:
                continue
            # 当日未收盘的日线不当作昨收；只取今天之前已完成的交易日。
            if date and date < today.isoformat() and close is not None and close > 0:
                bars.append({"date": date, "close": close, "volume": volume, "amount": amount,
                             "source": "eastmoney:kline" if source_index == 0 else "sina:kline",
                             "source_url": url, "volume_unit": "lot" if source_index == 0 else "share"})
        bars = sorted({r['date']:r for r in bars}.values(), key=lambda row:row['date'])
        if len(bars) >= 2 and (reference_date is None or bars[-1]['date'] == reference_date):
            return bars
    try:
        rows = baostock_daily(code, 20, indices=indices, adjustment='3')
        bars = [{**r, 'source':'baostock:daily', 'source_url':'https://www.baostock.com/', 'volume_unit':'share'}
                for r in rows if r.get('date','') < today.isoformat() and number(r.get('close')) is not None and r['close'] > 0]
        bars = sorted({r['date']:r for r in bars}.values(),key=lambda r:r['date'])
        return bars if len(bars)>=2 and (reference_date is None or bars[-1]['date']==reference_date) else []
    except Exception:
        return []


def baostock_close(codes, *, indices=False, names=None, reference_date=None):
    """Baostock 前一交易日收盘行：带成交量、成交额与换手率，仍只精确到交易日。"""
    names = names if isinstance(names, dict) else {}
    codes = list(codes)
    if not codes:
        return []
    series = baostock_many(codes, 20, indices=indices, adjustment="3")
    today = datetime.now(CN).date().isoformat()
    rows = []
    for code in codes:
        bars = series.get(code)
        if not isinstance(bars, list):
            continue
        # 只取今天之前已完成的交易日，盘后重跑也不会把当日 bar 当成昨收。
        bars = [bar for bar in bars if isinstance(bar.get("date"), str) and bar["date"] < today]
        bars = sorted({bar['date']: bar for bar in bars}.values(), key=lambda bar: bar['date'])
        if len(bars) < 2 or (reference_date is not None and bars[-1]['date'] != reference_date):
            continue
        last, previous = bars[-1], bars[-2]
        price, prior = number(last.get("close")), number(previous.get("close"))
        if price is None or prior is None or price <= 0 or prior <= 0:
            continue
        stamp = source_time(str(last.get("date")) + " 00:00:00")
        if stamp is None:
            continue
        pct_change = number(last.get("pctChg"))
        if pct_change is None:
            pct_change = round((price / prior - 1) * 100, 4)
        amount = number(last.get("amount"))
        volume = number(last.get("volume"))
        units = dict(UNITS)
        if indices:
            units.update(price="point", previous_close="point", volume="source_lot")
        rows.append({
            "code": code,
            "name": names.get(code) or (INDEX_NAMES.get(code) if indices else code),
            "price": price, "previous_close": prior, "pct_change": pct_change,
            "volume_ratio": None, "turnover": number(last.get("turn")),
            "amount_yi": amount / 1e8 if amount is not None else None,
            # Baostock 成交量单位已是股，不再像东财 K 线那样乘 100 手。
            "volume": None if indices else volume,
            "source": "baostock", "source_url": "https://www.baostock.com/",
            "units": units, "as_of": stamp, "time_known": True, "observed_at": utc_now(),
            "time_precision": "date", "price_basis": "daily_close", "adjustment": "unadjusted",
        })
    return rows


def _kline_close(codes, *, indices=False, names=None, reference_date=None):
    """东财/新浪 K 线兜底；无量比与换手率，成交量由手换算为股。"""
    names = names if isinstance(names, dict) else {}
    codes = list(codes)

    def series_for(code):
        try:
            return _kline(code, indices, reference_date=reference_date) if reference_date is not None else _kline(code, indices)
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=min(8, max(1, len(codes)))) as pool:
        series = list(pool.map(series_for, codes))
    rows = []
    for code, bars in zip(codes, series):
        if len(bars) < 2:
            continue
        last, previous = bars[-1], bars[-2]
        price, prior = last["close"], previous["close"]
        if price <= 0 or prior <= 0:
            continue
        stamp = source_time(last["date"] + " 00:00:00")
        if stamp is None:
            continue
        units = dict(UNITS)
        if indices:
            units.update(price="point", previous_close="point", volume="source_lot")
        amount = last.get("amount")
        volume = last.get("volume")
        rows.append({
            "code": code,
            "name": names.get(code) or (INDEX_NAMES.get(code) if indices else code),
            "price": price, "previous_close": prior,
            "pct_change": round((price / prior - 1) * 100, 4),
            "volume_ratio": None, "turnover": None,
            "amount_yi": amount / 1e8 if amount is not None else None,
            "volume": None if indices else (volume * (100 if last.get("volume_unit", "lot") == "lot" else 1) if volume is not None else None),
            "source": last.get("source", "eastmoney:kline"), "source_url": last.get("source_url", "https://quote.eastmoney.com/"),
            "adjustment": "unadjusted",
            "units": units, "as_of": stamp, "time_known": True, "observed_at": utc_now(),
            "time_precision": "date", "price_basis": "daily_close",
        })
    return rows


def daily_close(codes, *, indices=False, names=None, reference_date=None):
    """前一交易日收盘行（日期精度）；只读公开日线，不冒充当日行情。

    盘前集合竞价阶段没有成交价，实时快照拿不到可核验的昨收；日线是这时
    唯一干净、带明确交易日期的收盘来源。首选 Baostock（含换手率与成交量），
    失败或缺行的证券再回退东财/新浪 K 线。
    """
    names = names if isinstance(names, dict) else {}
    codes = list(codes)
    by_code = {}
    try:
        for row in baostock_close(codes, indices=indices, names=names, **({"reference_date": reference_date} if reference_date else {})):
            by_code[row["code"]] = row
    except Exception:
        by_code = {}
    missing = [code for code in codes if code not in by_code]
    if missing:
        for row in _kline_close(missing, indices=indices, names=names, reference_date=reference_date):
            by_code.setdefault(row["code"], row)
    return [by_code[code] for code in codes if code in by_code]
