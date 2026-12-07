"""简报资料按交易窗口组织；分页与缺口由程序记录，不推断完整历史。"""
import contextlib
import io
import json
import os
import subprocess
import sys
import threading
import time
from collections import deque
from datetime import datetime, timedelta, time as clock_time

import requests

from .contracts import CN, envelope, latest_time, security_code
from .news import sina, cls, directed, item, sina_stock
from .news_feeds import extended_sources
from .process import utf8_process_env
from .source_jobs import run_sources


PREMARKET_CUTOFF = clock_time(9, 15)


def brief_window(period, calendar, now):
    if calendar is None or now.tzinfo is None:
        raise ValueError('交易日历或当前时间未知')
    local = now.astimezone(CN)
    if period not in {'pre', 'post'} or not calendar.is_trading_day(local.date()):
        raise ValueError('简报类型或交易日无效')
    if (period == 'pre' and local.time() >= clock_time(9, 30)) or (period == 'post' and local.time() < clock_time(15)):
        raise ValueError('已错过盘前窗口或尚未到盘后窗口')
    for offset in range(1, 32):
        previous = local.date() - timedelta(days=offset)
        if calendar.is_trading_day(previous):
            break
    else:
        raise ValueError('前一交易日未知')
    end = min(local, datetime.combine(local.date(), PREMARKET_CUTOFF, CN)) if period == 'pre' else local
    return {'start': datetime.combine(previous, clock_time(15), CN).isoformat(), 'end': end.isoformat()}


def coverage_matches(section, expected, tolerance=0):
    """Check the declared window and each retained item's eligibility, without I/O."""
    data = section.get('data') or {}
    try:
        actual = data['window']
        start, end = (datetime.fromisoformat(actual[key]) for key in ('start', 'end'))
        expected_start, expected_end = (datetime.fromisoformat(expected[key]) for key in ('start', 'end'))
        if start != expected_start or end <= start or not 0 <= (expected_end - end).total_seconds() <= tolerance:
            return False
        for row in data['items']:
            at = datetime.fromisoformat(row['published_at'])
            if not start < at <= end or row.get('window_membership') == 'unknown':
                return False
        return True
    except (KeyError, TypeError, ValueError):
        return False


def collect_pages(fetch, window, *, max_pages=20, seconds=12):
    start, end = (datetime.fromisoformat(window[key]) for key in ('start', 'end'))
    seen, items = set(), {}
    deadline = time.monotonic() + seconds
    previous_oldest = None
    reason = 'page_limit'
    for page in range(1, max_pages + 1):
        if time.monotonic() >= deadline:
            reason = 'deadline'
            break
        try:
            rows = fetch(page)
        except Exception as exc:
            if not seen:
                raise
            reason = 'timeout' if isinstance(exc, (TimeoutError, requests.Timeout)) else 'source_unavailable'
            break
        if not isinstance(rows, list):
            raise ValueError('新闻页格式无效')
        if time.monotonic() >= deadline:
            reason = 'deadline'
            break
        if not rows:
            return {'items': list(items.values()), 'complete': True, 'pages': page, 'reason': 'exhausted'}
        ids = tuple(row['id'] for row in rows)
        if ids in seen:
            reason = 'repeated_page'
            break
        seen.add(ids)
        stamps = []
        for row in rows:
            stamp = row.get('published_at')
            if not row.get('time_known') or not stamp:
                continue
            at = datetime.fromisoformat(stamp)
            if at.tzinfo is None:
                continue
            stamps.append(at)
            if start < at <= end:
                items[row['id']] = row
        if len(stamps) != len(rows):
            reason = 'time_unknown'
            break
        if stamps != sorted(stamps, reverse=True) or (previous_oldest is not None and max(stamps) > previous_oldest):
            reason = 'ordering_unknown'
            break
        if min(stamps) <= start:
            return {'items': list(items.values()), 'complete': True, 'pages': page, 'reason': 'reached_start'}
        previous_oldest = min(stamps)
    return {'items': list(items.values()), 'complete': False, 'pages': len(seen), 'reason': reason}


def fetch_announcements(code, window):
    request={'code':security_code(code),'start':window['start'],'end':window['end']}
    r=subprocess.run(
        [sys.executable,'-m','huohuo.market.brief_materials'],
        input=json.dumps(request),
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='strict',
        timeout=13,
        env=utf8_process_env(),
    )
    if r.returncode or len(r.stdout)>500000: raise ValueError('公告来源失败或结果超限')
    rows=json.loads(r.stdout)
    if not isinstance(rows,list) or len(rows)>1000: raise ValueError('公告结果超限')
    return rows


def _read_material(request):
    name, code, window = request['source'], request.get('code'), request['window']
    if name == 'cninfo':
        rows = fetch_announcements(code, window)
        complete = all(row.get('window_membership') != 'unknown' for row in rows)
        return {'items': rows, 'complete': complete, 'pages': None,
                'reason': 'date_range' if complete else 'publication_time_unknown'}

    max_pages = 20
    if name == 'cls':
        before = int(datetime.fromisoformat(window['end']).timestamp())
        def fetch(page):
            nonlocal before
            rows = cls(50, before=before)
            stamps = [datetime.fromisoformat(row['published_at']).timestamp()
                      for row in rows if row.get('published_at')]
            if stamps:
                before = int(min(stamps))
            return rows
    elif name == 'sina':
        def fetch(page):
            return sina(50, page=page)
    elif name == 'eastmoney':
        def fetch(page):
            return directed(code, 50, page=page)
    else:
        max_pages = 1
        def fetch(page):
            return sina_stock(code, 50) if name == 'sina_stock' else extended_sources()[name](50)
    return collect_pages(fetch, window, max_pages=max_pages,
                         seconds=max(0, min(12, request['deadline'] - time.monotonic())))


def fetch_materials(codes, window, include_slow=False, *, deadline=None):
    deadline = deadline if deadline is not None else time.monotonic() + 15
    sources = [('sina', 'market_news', None), ('cls', 'market_news', None)]
    for code in codes:
        sources.extend([('eastmoney', 'company_news', code), ('sina_stock', 'company_news', code),
                        ('cninfo', 'announcements', code)])
    if include_slow:
        sources.extend((name, 'market_news', None) for name in extended_sources())
    # Reserve time to return completed material before the outer brief closes.
    leaf_deadline = deadline - 2
    jobs = deque((key, {'source': key[0], 'code': key[2], 'window': window, 'deadline': leaf_deadline})
                 for key in sources)
    outcomes = dict(run_sources(jobs, _read_material, deadline=leaf_deadline, capacity=8))
    items, summaries, warnings = {}, [], []
    for name, kind, code in sources:
        result = outcomes[(name, kind, code)]
        label = f'{name}:{code}' if code else name
        summary = {'source': label, 'kind': kind, **({'code': code} if code else {})}
        if 'source_error' in result:
            reason = result['source_error']
            summaries.append(dict(summary, status='unavailable', complete=False, reason=reason,
                                  coverage_reason=reason, count=0))
            warnings.append(f'{label} 资料读取失败，不能解释为没有消息或公告')
            continue
        rows = result['items']
        summaries.append(dict(summary, status='ok' if rows else 'empty', complete=result['complete'],
                              count=len(rows), coverage_reason=result['reason'], pages=result['pages']))
        if not result['complete']:
            warnings.append(f"{label} 未完整覆盖指定窗口：{result['reason']}")
        for row in rows:
            content = str(row.get('content', ''))
            # Keep the company/market provenance when the same headline appears in both feeds.
            identity = (kind, code, row['id'])
            items[identity] = dict(row, material_kind=kind, content=content[:500],
                                   content_truncated=len(content) > 500, **({'code': code} if code else {}))
    rows = sorted(items.values(), key=lambda row: (row.get('published_at') or '', row['id']), reverse=True)
    # Bound even copies with unusually long titles/URLs. Leave room for the other brief sections.
    total_bytes = 0
    retained = []
    for row in rows:
        size = len(json.dumps(row, ensure_ascii=False).encode('utf-8'))
        if len(retained) == 1000 or total_bytes + size > 1_400_000:
            break
        total_bytes += size
        retained.append(row)
    truncated = len(retained) < len(rows)
    complete = all(source['complete'] for source in summaries) and not truncated
    if truncated:
        warnings.append('资料超过输出上限，条目已截断，本次覆盖不完整')
    warnings.append('公告列表仅含标题与链接。边界日期缺少确切发布时刻的公告仅作候选。')
    confirmed = [row for row in retained if row.get('window_membership') != 'unknown']
    candidates = [row for row in retained if row.get('window_membership') == 'unknown']
    available = any(source['status'] != 'unavailable' for source in summaries)
    return envelope('brief_materials', {'items': confirmed, 'candidates': candidates,
                    'sources': summaries, 'window': window, 'coverage_version': 1,
                    'output_truncated': truncated, 'omitted_count': len(rows) - len(retained)},
                    as_of=latest_time(row.get('published_at') for row in confirmed),
                    complete=complete, warnings=warnings,
                    status='ok' if confirmed else 'empty' if available else 'unavailable')


def announcement_worker():
    watchdog=threading.Timer(12,lambda:os._exit(124))
    watchdog.daemon=True
    watchdog.start()
    request=json.loads(sys.stdin.read(1000)); code=security_code(request['code'])
    start,end=(datetime.fromisoformat(request[k]).astimezone(CN) for k in ('start','end'))
    if not 0 < (end-start).total_seconds() <= 32*86400: raise ValueError('公告窗口无效')
    with contextlib.redirect_stdout(io.StringIO()):
        import akshare as ak
        frame=ak.stock_zh_a_disclosure_report_cninfo(symbol=code,market='沪深京',start_date=start.strftime('%Y%m%d'),end_date=end.strftime('%Y%m%d'))
    if frame is None or len(frame)>200: raise ValueError('公告读取失败或超限')
    rows=[]
    for raw in frame.to_dict('records'):
        if str(raw.get('代码','')).zfill(6)!=code: raise ValueError('公告主体不匹配')
        published=str(raw.get('公告时间',''))
        if len(published)==10: published+=' 00:00:00'
        row=item(raw.get('公告标题'),None,raw.get('公告链接'),published,'巨潮资讯',provider='cninfo',source_url='https://www.cninfo.com.cn/',code=code)
        if row is None or not row['time_known']: raise ValueError('公告时间未知')
        at=datetime.fromisoformat(row['published_at']).astimezone(CN)
        row['time_precision']='date' if at.time()==clock_time(0) else 'second'
        row['window_membership']='confirmed'
        # 只有日期的记录保留为候选，不能伪造准确发布时间或排除当日潜在公告。
        if row['time_precision']=='date':
            if not start.date()<=at.date()<=end.date(): continue
            if at.date() in {start.date(),end.date()}: row['window_membership']='unknown'
        elif not start<at<=end: continue
        rows.append(row)
    print(json.dumps(rows,ensure_ascii=False,allow_nan=False))

if __name__=='__main__': announcement_worker()
