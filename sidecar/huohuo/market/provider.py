"""可由父进程强制终止的一次公开资料查询。"""
import json
import sys
from collections import deque
import time as clock
from datetime import datetime, time, timedelta, date

from .contracts import CN, envelope, finite_json, latest_time, source_time, validate
from .news import fetch_news
from .quotes import INDICES, daily_close, fetch_quotes, is_previous_close
from .scan import fetch_scan
from .technical import fetch_technical
from .source_jobs import run_sources
from .market_context import fetch_breadth, fetch_industry_context

from .brief_materials import PREMARKET_CUTOFF, fetch_materials


def _premarket_news(section):
    """盘前只保留截至 09:15 已发布的资讯；开盘后的盘中即时条目不是盘前依据。"""
    data = section.get("data") if isinstance(section, dict) else None
    items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        return section
    cutoff = datetime.combine(datetime.now(CN).date(), PREMARKET_CUTOFF, tzinfo=CN)
    kept, dropped = [], 0
    for entry in items:
        stamp = source_time(entry.get("published_at")) if isinstance(entry, dict) else None
        if stamp is None:
            # 时间未知无法归属窗口；保留它，来源 complete 已为 False，不会被当成定稿材料。
            kept.append(entry)
        elif datetime.fromisoformat(stamp).astimezone(CN) <= cutoff:
            kept.append(entry)
        else:
            dropped += 1
    if not dropped:
        return section
    result = dict(section)
    filtered = dict(data)
    filtered["items"] = kept
    result["data"] = filtered
    result["as_of"] = latest_time(entry.get("published_at") for entry in kept if isinstance(entry, dict))
    result["time_known"] = bool(result["as_of"])
    if not kept and result.get("status") == "ok":
        result["status"] = "empty"
    result["warnings"] = list(section.get("warnings") or []) + [
        f"盘前口径：已剔除 {dropped} 条 09:15 之后发布的盘中资讯"]
    return result


def _pre_close(section, codes, *, indices=False, reference_date=None):
    """盘前用前一交易日日线收盘兜底，并保留逐行口径标注。

    09:15 起集合竞价没有成交价，实时快照给不出可核验的昨收；只有日线能提供
    带明确交易日期的收盘。日线行标注 price_basis/time_precision，不冒充当日行情。
    """
    data = section.get("data") if isinstance(section, dict) else None
    rows = data.get("items") if isinstance(data, dict) else None
    rows = [row for row in rows if isinstance(row, dict)] if isinstance(rows, list) else []
    today = datetime.now(CN).date()
    def usable(row):
        return is_previous_close(row, today) and (reference_date is None or datetime.fromisoformat(row['as_of']).astimezone(CN).date().isoformat()==reference_date)
    if len(rows) == len(codes) and all(usable(row) for row in rows):
        return section
    names = {row.get("code"): row.get("name") for row in rows}
    try:
        closed = daily_close(codes, indices=indices, names=names, **({"reference_date":reference_date} if reference_date else {}))
    except Exception:
        closed = []
    by_code = {row["code"]: row for row in closed}
    for row in rows:
        if row.get("code") in codes and row.get("code") not in by_code and usable(row):
            by_code[row["code"]] = row
    merged = [by_code[code] for code in codes if code in by_code]
    if not merged:
        return section
    warnings = list(section.get("warnings") or [])
    if any(row.get("price_basis") == "daily_close" for row in merged):
        gap = "不含量比" + ("" if any(row.get("turnover") is not None for row in merged) else "与换手率")
        warnings.append("盘前实时快照不能提供前一交易日收盘；改用日线收盘"
                        f"（日期精度，{gap}，不表示当日行情）")
    sources = sorted({str(row["source"]) for row in merged if row.get("source")})
    return envelope("+".join(sources) or str(section.get("source") or "eastmoney:kline"),
                    {"items": merged, "requested_codes": list(codes)},
                    as_of=latest_time(row.get("as_of") for row in merged),
                    complete=len(merged) == len(codes) and all(
                        row.get("time_known") is True and row.get("price") is not None
                        and row.get("previous_close") is not None and row.get("pct_change") is not None
                        for row in merged),
                    warnings=warnings, status="ok")


def _brief_source(request):
    kind = request['kind']
    if kind == 'breadth':
        return fetch_breadth(deadline=request.get('deadline'))
    if kind == 'industry_context':
        return fetch_industry_context(deadline=request.get('deadline'))
    if kind in {'quotes', 'indices'}:
        codes, indices = request['codes'], kind == 'indices'
        section = fetch_quotes(codes, indices=indices, closing_reference=not request['pre'],
                               closing_at=request.get('closing_at'))
        if not request['pre']:
            return section
        return _pre_close(section, codes, indices=indices, reference_date=request.get('reference_date'))
    if kind == 'technical':
        return fetch_technical({'code': request['code'], 'lookback': 120},
                               reference_date=date.fromisoformat(request['reference_date']),
                               deadline=request['deadline'])
    if kind == 'news' and request.get('window'):
        return fetch_materials(request['codes'], request['window'], request['include_slow'],
                               deadline=request['deadline'])
    query = {'limit': 20, 'include_slow': request.get('include_slow', False)}
    if kind == 'directed_news':
        query = {'limit': 20, 'code': request['code']}
    result = fetch_news(query, deadline=request['deadline'],
                        since=datetime.fromisoformat(request['since']),
                        until=datetime.fromisoformat(request['until']))
    return _headline_excerpt(result, directed=(kind == 'directed_news'), name=request.get('name'))


def _headline_excerpt(result, *, directed, name=None):
    data = result['data']
    items = data.get('items') or []
    if directed:
        items = [dict(entry, subject_relevance='headline_match' if
                 name and name in entry.get('title', '')
                 else 'unconfirmed') for entry in items]
        data['unconfirmed_count'] = sum(entry['subject_relevance'] == 'unconfirmed' for entry in items)
        items.sort(key=lambda entry: entry['subject_relevance'] == 'headline_match', reverse=True)
    data['retained_count'] = min(5, len(items))
    data['omitted_count'] = max(0, len(items) - 5)
    data['items'] = [dict(entry, title=' '.join(entry.get('title', '').split())[:180],
                          content=' '.join(entry.get('content', '').split())[:400]) for entry in items[:5]]
    return result


def _directed_materials(materials, code, name):
    data = materials['data']
    sources = [s for s in data.get('sources', []) if s.get('code') == code and s['kind'] == 'company_news']
    if not sources:
        return _section_failure('directed_news', data.get('failure_reason', 'unavailable'))
    items = [row for row in data.get('items', []) if row.get('code') == code and row['material_kind'] == 'company_news']
    complete = all(s['complete'] for s in sources) and not data.get('output_truncated')
    available = any(s['status'] != 'unavailable' for s in sources)
    section = envelope('directed_news', {'items': items, 'code': code, 'sources': sources,
                       'window': data['window']}, as_of=latest_time(row['published_at'] for row in items),
                       complete=complete, status='ok' if items else 'empty' if available else 'unavailable')
    return _headline_excerpt(section, directed=True, name=name)


def _section_failure(kind, reason):
    message = '本次查询超过截止时间' if reason == 'timeout' else '本次来源暂不可用'
    return envelope(kind, {'failure_reason': reason}, status='unavailable', complete=False,
                    warnings=[message])


def brief(request, *, closing_at=None, execution_at=None, window=None):
    pre = request['period'] == 'pre'
    at = datetime.fromisoformat(execution_at).astimezone(CN) if execution_at else datetime.now(CN)
    cutoff = min(at, datetime.combine(at.date(), PREMARKET_CUTOFF, tzinfo=CN)) if pre else at
    deadline = clock.monotonic() + (18 if pre else 20)
    sections, technical, directed = {}, {}, {}
    jobs = deque([
        ('quotes', {'kind': 'quotes', 'codes': request['codes'], 'pre': pre, 'closing_at': closing_at}),
        ('indices', {'kind': 'indices', 'codes': list(INDICES), 'pre': pre, 'closing_at': closing_at}),
        ('news', {'kind': 'news', 'include_slow': request.get('include_slow', False), 'deadline': deadline,
                  'since': (cutoff - timedelta(days=3)).isoformat(), 'until': cutoff.isoformat()}),
        ('breadth', {'kind': 'breadth', 'deadline': deadline}),
        ('industry_context', {'kind': 'industry_context', 'deadline': deadline}),
    ])
    if window is not None:
        for key, payload in jobs:
            if key == 'news':
                payload.update(window=window, codes=request['codes'])
            elif pre:
                payload['reference_date'] = datetime.fromisoformat(window['start']).date().isoformat()
    for key, result in run_sources(jobs, _brief_source, deadline=deadline):
        if result.get('source_error'):
            result = _section_failure(key[0] if isinstance(key, tuple) else key, result['source_error'])
        if isinstance(key, tuple):
            kind, code = key
            (technical if kind == 'technical' else directed)[code] = result
            continue
        if key == 'news' and window is not None and result.get('status') == 'unavailable':
            result['data'].update(coverage_version=1, window=window)
        sections[key] = result
        if key == 'quotes':
            rows = (result.get('data') or {}).get('items') or []
            for code in request['codes']:
                stock = next((row for row in rows if row.get('code') == code), {})
                if result.get('status') != 'ok' or not stock:
                    technical[code] = _section_failure('technical', 'reference_unavailable')
                    directed[code] = _section_failure('directed_news', 'reference_unavailable')
                    continue
                stamp = source_time(stock.get('as_of'))
                reference = datetime.fromisoformat(stamp).astimezone(CN).date() if pre and stamp else at.date()
                since = datetime.combine(reference, time(15) if pre else time(0), tzinfo=CN)
                jobs.append((('technical', code), {'kind': 'technical', 'code': code,
                            'reference_date': reference.isoformat(), 'deadline': deadline}))
                if window is None:
                    jobs.append((('directed_news', code), {'kind': 'directed_news', 'code': code,
                                'name': stock.get('name'), 'since': since.isoformat(), 'until': cutoff.isoformat(), 'deadline': deadline}))
    if window is not None:
        for row in sections['quotes']['data'].get('items', []):
            if row['code'] in request['codes'] and row['code'] not in directed:
                directed[row['code']] = _directed_materials(sections['news'], row['code'], row.get('name'))
    for code in request['codes']:
        technical.setdefault(code, _section_failure('technical', 'deadline'))
        directed.setdefault(code, _section_failure('directed_news', 'deadline'))
    ready = [s for s in sections.values() if s['status'] in {'ok', 'empty'}]
    all_sections = [*sections.values(), *technical.values(), *directed.values()]
    warnings = [f'{name}：{warning}' for name, section in sections.items() for warning in section['warnings']]
    return envelope('market_brief', {'period': request['period'], 'brief_schema_version': 2,
                    **sections, 'technical': technical, 'directed_news': directed,
                    'news_cutoff': cutoff.isoformat()},
                    as_of=latest_time(s['as_of'] for s in sections.values()),
                    complete=all(s['complete'] and s['status'] != 'unavailable' for s in all_sections),
                    status='ok' if ready else 'unavailable', warnings=warnings)


def dispatch(request):
    # _closing_at 由 MarketData 校验公开请求后附加。
    closing_at = source_time(request.get('_closing_at')) if isinstance(request, dict) else None
    execution_at = source_time(request.get('_execution_at')) if isinstance(request, dict) else None
    window = request.get('_window')
    request = {key: value for key, value in request.items() if key not in {'_closing_at', '_execution_at', '_window'}}
    request = validate(request)
    op = request["operation"]
    if op == "quotes":
        if request.get("asset_scope") == "index":
            return fetch_quotes(request["codes"], indices=True)
        return fetch_quotes(request["codes"])
    if op == "scan":
        return fetch_scan(request)
    if op == "technical":
        return fetch_technical(request)
    if op == "news":
        return fetch_news(request)
    return brief(request, closing_at=closing_at, execution_at=execution_at, window=window)


if __name__ == "__main__":
    try:
        request = json.loads(sys.stdin.read(10_000))
        result = dispatch(request)
    except Exception as exc:
        result = envelope("unavailable", {}, status="unavailable", complete=False,
                          warnings=[f"公开市场资料暂不可用（{type(exc).__name__}）"])
    print(json.dumps(finite_json(result), ensure_ascii=False, allow_nan=False))
