"""Project a market brief from its own saved closing-reference evidence."""
import json
from decimal import Decimal
from datetime import datetime
from ..market.contracts import CN

from ..market.contracts import UNITS, number
from ..market.quotes import INDEX_NAMES


def brief_message(db, name, scope, saved, result):
    pre = scope['period'] == 'pre'
    title = f"{name} · {'盘前简报' if pre else '收盘复盘'}"
    if saved and saved['outcome'] == 'completed':
        rows = db.execute(
            'SELECT document FROM evidence WHERE attempt_id=? AND id IN (SELECT value FROM json_each(?))',
            (saved['run_id'], json.dumps(result.get('evidence_ids') or [])),
        )
        documents = [json.loads(row['document']) for row in rows]
        bodies = {
            _body(doc, scope['entity_id'].split(':')[-1], pre)
            for doc in documents
            if doc.get('status') == 'ok' and doc.get('scope') == scope
            and doc.get('basis', {}).get('basis') == 'closing_reference'
        }
        if len(bodies) == 1 and None not in bodies:
            body = bodies.pop()
            if saved['stale']:
                body += '\n此为历史资料，已过时或约定版本已变化。'
            return {'title': title, 'body': body}

    gap = '这次执行没有留存可核对的简报结论。'
    if saved and saved['outcome'] == 'failed':
        if result.get('error'):
            gap = ' '.join(result['error'].split())[:200]
        row = db.execute(
            "SELECT document FROM evidence WHERE attempt_id=? AND json_extract(document,'$.status')!='ok' "
            'ORDER BY created_at DESC,id DESC LIMIT 1',
            (saved['run_id'],),
        ).fetchone()
        if row:
            gap = _source_gap(json.loads(row['document'])) or gap
    return {'title': title, 'body': f'本次{"盘前简报" if pre else "收盘复盘"}未完成。{gap}'}


def _source_gap(doc):
    basis = doc.get('basis') or {}
    if basis.get('reason') == 'brief_incomplete':
        sections = doc.get('values') or {}
        names = {'quotes': '个股收盘行情', 'indices': '指数收盘行情', 'news': '新闻资料'}
        missing = []
        for key, label in names.items():
            section = sections.get(key) or {}
            if section.get('complete') is not True or section.get('cache') == 'stale':
                missing.append(label)
        if missing:
            return '缺少完整的' + '、'.join(missing) + '。'
    warnings = basis.get('warnings') or []
    return warnings[0].rstrip('。') + '。' if warnings else None


def _metric(row, key):
    return number(row.get(key)) if row.get('units', {}).get(key) == UNITS[key] else None


def _body(doc, code, pre):
    data = doc['values']
    stock = next((row for row in data['quotes']['data']['items'] if row['code'] == code), {})
    price, change = _metric(stock, 'price'), _metric(stock, 'pct_change')
    date = doc['basis'].get('reference_date')
    if price is None or change is None or not date:
        return None
    basis = '前一交易日' if pre else ''
    lines = [f'{basis}{date} 收盘参考价 {price:.2f} 元，涨跌幅 {change:+.2f}%。']
    comparisons = []
    indices = {row['code']: row for row in data['indices']['data']['items']}
    for index_code, name in INDEX_NAMES.items():
        benchmark = _metric(indices.get(index_code, {}), 'pct_change')
        if benchmark is None:
            comparisons.append(f'缺少{name}涨跌幅')
            continue
        difference = Decimal(str(change)) - Decimal(str(benchmark))
        if difference == 0:
            comparisons.append(f'与{name}持平')
        else:
            direction = '跑赢' if difference > 0 else '跑输'
            points = abs(difference)
            magnitude = '不足 0.01' if points < Decimal('0.01') else f'{points:.2f}'
            comparisons.append(f'{direction}{name} {magnitude} 个百分点')
    lines.append('，'.join(comparisons) + '。')

    facts, missing = [], []
    for key, label, suffix, precision in (
        ('amount_yi', '成交额', ' 亿元', 2), ('volume', '成交量', ' 股', 0),
        ('turnover', '换手率', '%', 2), ('volume_ratio', '量比', '', 2),
    ):
        value = _metric(stock, key)
        if value is None:
            missing.append(label)
        else:
            facts.append(f'{label} {value:,.{precision}f}{suffix}')
    if facts:
        lines.append('，'.join(facts) + '。')
    if missing:
        lines.append('缺少' + '、'.join(missing) + '。')
    lines.extend(_breadth(data.get('breadth')))
    lines.extend(_industry_context(data.get('industry_context')))
    lines.extend(_technical(data.get('technical', {}).get(code), doc['basis']['reference_date']))
    lines.extend(_news(data.get('directed_news', {}).get(code)))
    lines.extend(_coverage(data.get('news'), code))
    return '\n'.join(lines)


def _coverage(section, code):
    if not section:
        return []
    data = section.get('data') or {}
    if data.get('coverage_version') != 1:
        return []
    if data.get('failure_reason') == 'window_mismatch':
        return ['市场资讯和公告的时间窗口无法核实，已排除相关材料。']
    if section.get('status') == 'unavailable' and data.get('failure_reason'):
        return [_unavailable(section, '市场资讯和公司公告')]
    sources = data.get('sources') or []
    gaps = []
    if any(s.get('kind') == 'market_news' and not s.get('complete') for s in sources):
        gaps.append('市场快讯覆盖不完整。')
    for source in sources:
        if source.get('kind') != 'announcements' or source.get('code') != code:
            continue
        if source.get('status') == 'unavailable':
            gaps.append('公司公告查询超时。' if source.get('reason') == 'timeout' else '公司公告来源暂不可用。')
        elif source.get('coverage_reason') == 'publication_time_unknown':
            gaps.append('部分公司公告只有日期，无法确认是否在本次窗口内。')
    if data.get('output_truncated'):
        gaps.append('资料条目超过保存上限，本次覆盖不完整。')
    return gaps


def _unavailable(section, label):
    if section is None:
        return f'本次未采集{label}。'
    data = section.get('data') or {}
    reason = data.get('failure_reason')
    if not reason and any(source.get('reason') == 'timeout' for source in data.get('sources', [])):
        reason = 'timeout'
    return f'{label}本次查询超时。' if reason == 'timeout' else f'{label}本次来源暂不可用。'


def _technical(section, reference):
    if not section or section.get('status') != 'ok':
        return [_unavailable(section, '技术指标') + '技术面待核实。']
    data = section.get('data') or {}
    through = data.get('through')
    if not through or through != reference:
        return [f'技术资料截至 {through or "未知日期"}，本次尚缺 {reference} 完整日线，技术面待核实。']
    indicators = data.get('indicators') or {}
    gaps = data.get('indicator_gaps') or {}
    ma = indicators.get('ma') or {}
    adjustment = {'qfq': '前复权', 'unadjusted': '未复权'}.get(data.get('adjustment'), '复权口径未知')
    facts = []
    bars = data.get('bars') or []
    close = number(bars[-1].get('close')) if bars else None
    ma20 = number(ma.get('ma20')) if 'ma20' not in gaps else None
    if ma20 is not None and close is not None:
        relation = '上方' if close > ma20 else '下方' if close < ma20 else '附近'
        facts.append(f'收盘位于20日均线{relation}（MA20 {ma20:.3f} 元）')
    if ma.get('trend') and all('ma'+str(n) not in gaps for n in (5, 10, 20, 60)):
        facts.append(ma['trend'])
    rsi = number((indicators.get('rsi') or {}).get('rsi14')) if 'rsi14' not in gaps else None
    if rsi is not None:
        facts.append(f'RSI14 {rsi:.2f}')
    hist = number((indicators.get('macd') or {}).get('hist')) if 'macd' not in gaps else None
    if hist is not None:
        facts.append(f'MACD柱值 {hist:.3f}')
    lines = [f'技术面（截至 {through}，{adjustment}）：' + ('，'.join(facts) + '。' if facts else '现有日线不足以形成上述指标结论。')]
    if any(source.get('reason') == 'timeout' for source in data.get('sources', [])):
        lines.append('部分技术来源查询超时，已保留上述可核对指标。')
    if gaps:
        labels = {'ma5': 'MA5', 'ma10': 'MA10', 'ma20': 'MA20', 'ma60': 'MA60', 'rsi14': 'RSI14',
                  'macd': 'MACD', 'kdj': 'KDJ', 'boll': '布林带', 'pattern': '量价形态', 'support_resistance': '支撑压力'}
        grouped = {}
        for key, gap in gaps.items():
            grouped.setdefault(gap.get('reason', 'unknown'), []).append(labels.get(key, key))
        reasons = {'history_insufficient': f'仅有 {len(bars)} 根可核对日线，窗口不足',
                   'volume_missing': '成交量资料不足', 'reference_date_missing': '缺少本次基准日日线'}
        for reason, names in grouped.items():
            lines.append(reasons.get(reason, '技术资料不足') + '：' + '、'.join(names) + '。')
    return lines


def _breadth(section):
    if not section or section.get('status') != 'ok':
        return [_unavailable(section, '市场涨跌家数与涨跌停候选') + '广度待核实。']
    data = section.get('data') or {}
    up, down, flat = (number(data.get(key)) for key in ('up_count', 'down_count', 'flat_count'))
    up_candidates, down_candidates = (
        number(data.get(key)) for key in ('limit_up_candidates', 'limit_down_candidates')
    )
    if None in (up, down, flat):
        return ['市场广度返回不完整，涨跌家数待核实。']
    text = f'市场广度：上涨 {int(up)} 家、下跌 {int(down)} 家、平盘 {int(flat)} 家'
    if up_candidates is not None and down_candidates is not None:
        text += f'；涨停候选 {int(up_candidates)} 家、跌停候选 {int(down_candidates)} 家'
    text += '。涨跌停仅为阈值候选，非交易所最终确认。'
    if section.get('complete') is not True:
        text += '本次全市场快照未声明完整，存在遗漏。'
    return [text]


def _industry_context(section):
    if not section or section.get('status') != 'ok':
        return [_unavailable(section, '行业强弱与资金流') + '板块结构待核实。']
    data = section.get('data') or {}
    top = data.get('top_by_change') or []
    bottom = data.get('bottom_by_change') or []
    flow = data.get('top_by_net_flow') or []

    def labels(rows, value):
        output = []
        for row in rows[:3]:
            if not isinstance(row, dict):
                continue
            board = str(row.get('board') or '').strip()
            metric = number(row.get(value))
            if board and metric is not None:
                output.append(f'{board} {metric:+.2f}' + ('%' if value == 'pct_change' else ''))
        return output

    lines = []
    strong, weak = labels(top, 'pct_change'), labels(bottom, 'pct_change')
    if strong:
        lines.append('涨幅靠前行业：' + '、'.join(strong) + '。')
    if weak:
        lines.append('跌幅靠前行业：' + '、'.join(weak) + '。')
    if flow:
        lines.append(
            '行业净额靠前（来源原值，单位未独立核验）：'
            + '、'.join(labels(flow, 'net_flow_source_value'))
            + '。'
        )
    if not lines:
        lines.append('行业强弱和资金流来源返回空值，板块结构待核实。')
    return lines


def _news(section):
    if not section or section.get('status') not in {'ok', 'empty'}:
        return [_unavailable(section, '个股新闻') + '消息面待核实。']
    data = section.get('data') or {}
    candidates = data.get('items') or []
    items = [entry for entry in candidates if entry.get('subject_relevance') != 'unconfirmed']
    partial = section.get('complete') is not True
    reasons = {source.get('reason') for source in data.get('sources', []) if source.get('status') == 'unavailable'}
    limits = []
    if reasons:
        limits.append('部分来源查询超时' if 'timeout' in reasons else '部分来源暂不可用')
    unknown_time = (data.get('query_window') or {}).get('unknown_time_count', 0)
    if unknown_time:
        limits.append(f'{unknown_time} 条候选发布时间未知，已排除')
    coverage = '；'.join(limits) or '来源覆盖不完整'
    if not items and candidates:
        lines = ['个股新闻：本次按代码返回的候选标题未明确提及本股，相关性及消息面待核实。']
        if partial:
            lines.append(f'个股新闻{coverage}，本次覆盖不足。')
        return lines
    if not items:
        return [f'个股新闻{coverage}，本次覆盖不足，消息面待核实。' if partial else
                '个股新闻：本次来源返回且落在查询窗口内的条目为空。']
    lines = ['个股新闻（北京时间，标题线索，原文见本次依据，影响待核实' + ('，' + coverage if partial else '') + '）：']
    for entry in items[:2]:
        title = ' '.join(str(entry.get('title') or '').split())[:65]
        stamp = datetime.fromisoformat(entry['published_at']).astimezone(CN).strftime('%m-%d %H:%M') if entry.get('published_at') else '时间未知'
        lines.append(f'· {stamp} {title}')
    return lines
