"""Disclosure windows, market identity and chronology shared by both research tools."""
from datetime import date, datetime, timedelta, timezone
import re
from urllib.parse import parse_qs, urlsplit

SHANGHAI = timezone(timedelta(hours=8))
FUNCTION = 'stock_zh_a_disclosure_report_cninfo'


def disclosure_window(start=None, end=None, *, days=365, today=None):
    try:
        last = date.fromisoformat(end) if end else today or datetime.now(SHANGHAI).date()
        first = date.fromisoformat(start) if start else last - timedelta(days=int(days))
        if first > last:
            raise ValueError
    except (ValueError, TypeError, OverflowError):
        raise ValueError('公告查询日期无效，请核对起止日期。') from None
    # Issuers also publish on weekends. Never move the requested end to Friday.
    return first.strftime('%Y%m%d'), last.strftime('%Y%m%d')


def requested_window(request):
    # Preserve the existing per-provider date override contract at the gateway too.
    return disclosure_window(request.params.get('start_date') or request.start_date,
                             request.params.get('end_date') or request.end_date,
                             days=request.params.get('days',365))


def exchange_suffix(symbol, market):
    expected = {"HKEX": r"[08][0-9]{4}", "BSE": r"92[0-9]{4}", "CN": r"[036][0-9]{5}"}
    if market not in expected or not re.fullmatch(expected[market], symbol or ""):
        raise ValueError("披露代码与市场不符。")
    return {"HKEX": "HK", "BSE": "BJ", "CN": "SH" if symbol.startswith("6") else "SZ"}[market]


def cninfo_kwargs(request, symbol):
    exchange_suffix(symbol,request.market)
    start, end = requested_window(request)
    options = {'market':'港股' if request.market == 'HKEX' else '沪深京',
               'symbol':symbol, 'start_date':start, 'end_date':end}
    if request.params.get('keyword'):
        options['keyword'] = request.params['keyword']
    return options


def _time(value):
    try:
        if isinstance(value, (int,float)) and not isinstance(value,bool):
            return datetime.fromtimestamp(value / 1000, SHANGHAI)
        stamp = datetime.fromisoformat(str(value).strip())
        return stamp.astimezone(SHANGHAI) if stamp.tzinfo else stamp.replace(tzinfo=SHANGHAI)
    except (ValueError, OverflowError, OSError):
        return None


def _field(row, *keys):
    return next((row[k] for k in keys if row.get(k) not in (None, '')), None)


def _matches(row, code):
    suffix = exchange_suffix(code,'HKEX' if len(code) == 5 else 'BSE' if code.startswith('92') else 'CN')
    exchange = {'SH':'SSE','SZ':'SZSE','HK':'HKEX','BJ':'BSE'}[suffix]
    for field in ('证券代码', '代码', '股票代码', 'secCode', 'ts_code', 'stock_code', 'symbol', 'code'):
        symbol = row.get(field)
        if symbol is not None and str(symbol).strip().upper() not in (code, code + '.' + suffix):
            return False
    for field in ('exchange', '交易所', 'market'):
        market = row.get(field)
        if market and market not in ('港股' if suffix == 'HK' else '沪深京', suffix, exchange):
            return False
    link = _field(row, '公告链接', 'url', 'link')
    if link:
        params = parse_qs(urlsplit(str(link)).query)
        if params.get('stockCode', [code]) != [code]:
            return False
        identifier = _field(row, 'announcementId','announcement_id','ann_id','id')
        if identifier is not None and 'announcementId' in params and params['announcementId'] != [str(identifier)]:
            return False
    return True


def select_disclosures(rows, code, start, end, *, keyword='', limit=None):
    """Validate and sort all pages before limiting. Keep distinct revision IDs."""
    if not isinstance(rows, list):
        raise ValueError('公告响应缺少清单。')
    rejected, unique = 0, {}
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('公告记录格式异常。')
        stamp = _time(_field(row,'公告时间','公告日期','announcementTime','ann_date','pub_time','date'))
        title = _field(row,'公告标题','标题','announcementTitle','title')
        if (not stamp or not title or not _matches(row,code)
                or not start <= stamp.strftime('%Y%m%d') <= end):
            rejected += 1
            continue
        link = str(_field(row, '公告链接', 'url', 'link') or '')
        identifier = _field(row, 'announcementId','announcement_id','ann_id','id')
        if identifier is None:
            identifier = parse_qs(urlsplit(link).query).get('announcementId',[None])[0]
        key = str(identifier or link or (stamp.isoformat(), title))
        prior = unique.get(key)
        if prior and (prior[0] != stamp or prior[1] != title):
            raise ValueError('同一公告编号对应不同时间或标题，请重新核对来源。')
        unique[key] = (stamp, title, row)
    if rows and not unique:
        raise ValueError('公告均不在查询区间、证券不符或缺少必要字段，不能认定没有公告。')
    ordered = sorted(unique.items(), key=lambda pair: (-pair[1][0].timestamp(), pair[0]))
    matches = [entry[2] for _,entry in ordered if not keyword or keyword.casefold() in str(entry[1]).casefold()]
    return matches[:limit], {'matching_count':len(matches), 'rejected_count':rejected,
                             'duplicate_count':len(rows) - rejected - len(unique),
                             'truncated':limit is not None and len(matches) > limit}
