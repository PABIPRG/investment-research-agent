"""用受控内容块生成可下载的静态报告。用户和模型文本只放入转义后的文本节点。"""
from base64 import b64encode
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from html import escape

from ..contracts import Invalid, text
from .diagrams import LAYOUTS, diagram
from .fields import MAX_FILE, exact, paragraph_text, select_columns
from .report_charts import chart, display, unit
from .report_style import STYLE
from .vector import canvas


def _local_time(value):
    try:
        when = datetime.fromisoformat(value)
        if when.tzinfo is not None:
            return when.astimezone(timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M')
    except (TypeError, ValueError, OverflowError):
        pass
    return '未知'


def _provider(source):
    return (source.get('source') or '、'.join(source.get('content_upstreams', []))
            or source.get('tool_id') or '未知来源')


def _index_section(table, source):
    rows = table['rows']
    values = [row['close'] for row in rows if row['close'] is not None]
    low, high = min(values), max(values)
    missing = len(rows) - len(values)
    coverage = f'{len(values)} 个有效收盘点位'
    if missing:
        coverage += f'，{missing} 条缺失，图中断线显示'
    provider = _provider(source)
    provider = {'akshare.stock_zh_index_daily': '新浪财经',
                'akshare.stock_zh_index_hist_csindex': '中证指数'}.get(provider, provider)
    warnings = ''.join(f'<p class="warning">{escape(w)}</p>' for w in source.get('warnings', []))
    detail = ''.join(f'<tr><td>{r["date"]}</td><td>{r["close"] if r["close"] is not None else "缺失"}</td></tr>'
                     for r in rows)
    latest = rows[-1]['close']
    return f'''<section>
<h2>{escape(table['name'])} <small>{escape(table['code'])}</small></h2>
<p>{rows[0]['date']} 至 {rows[-1]['date']} · {coverage}</p>
{warnings}
<dl><div><dt>期末收盘（点）</dt><dd>{latest if latest is not None else "缺失"}</dd></div>
<div><dt>最高收盘</dt><dd>{high}</dd></div><div><dt>最低收盘</dt><dd>{low}</dd></div></dl>
{chart(table, 'date', ['close'], 'line', '每日收盘点位', index_report=True)}
<p class="source"><span>来源 · {escape(provider)}</span><span>采集时间 · {_local_time(source.get('fetched_at'))}（北京时间）</span></p>
<p class="evidence">证据编号 · {escape(table['evidence_id'])}</p>
<details open><summary>每日明细</summary>
<div class="scroll" tabindex="0" role="region" aria-label="每日明细">
<table><thead><tr><th scope="col">日期</th><th scope="col">收盘点位（点）</th></tr></thead>
<tbody>{detail}</tbody></table></div></details></section>'''


def _label(column):
    suffix = unit(column)
    return escape(column['label'] + (f'（{suffix}）' if suffix else ''))


def _table(table):
    headers, rows = [], []
    columns = table['columns']
    classes = ['numeric' if c['type'] in ('number', 'percent') else c['type'] for c in columns]
    for c, kind in zip(columns, classes):
        suffix = f'<span class="column-unit">（{escape(unit(c))}）</span>' if unit(c) else ''
        headers.append(f'<th class="{kind}" scope="col">{escape(c["label"])}{suffix}</th>')
    for row in table['rows']:
        cells = []
        for column, kind in zip(columns, classes):
            value = row[column['key']]
            css = kind if value is not None else kind + ' missing'
            cells.append(f'<td class="{css}">{escape(display(value, column))}</td>')
        rows.append('<tr>' + ''.join(cells) + '</tr>')
    return f'''<div class="scroll" tabindex="0" role="region" aria-label="{escape(table['name'])}明细">
<table><thead><tr>{"".join(headers)}</tr></thead><tbody>{"".join(rows)}</tbody></table></div>'''


def _metrics(table, block):
    index = block['row']
    if type(index) is not int or not 0 <= index < len(table['rows']):
        raise Invalid('指标须选择表中存在的行，行号从 0 开始')
    row = table['rows'][index]
    items = ''.join(f'<div><dt>{_label(c)}</dt><dd>{escape(display(row[c["key"]], c))}</dd></div>'
                    for c in select_columns(table, block['columns']))
    return f'<dl>{items}</dl>'


def _origin(item, ids):
    origin = item['origin']
    if origin == 'evidence':
        return f'原始数据 · 来源 {ids.index(item["evidence_id"]) + 1}'
    if origin == 'user_provided':
        if 'nodes' in item:
            return '用户提供 · 模型整理，未逐项核验'
        return '用户提供 · 模型整理，未逐值核验' if 'rows' in item else '用户提供 · 原文摘录'
    return '模型分析'


def _byline(title, item, ids):
    origin, label = item['origin'], _origin(item, ids)
    heading = f'<h2>{escape(title)}</h2>' if title else ''
    return f'<div class="byline">{heading}<small class="{origin}-label">{label}</small></div>'


def _sections(tables, metadata):
    by_name = {t['name']: t for t in tables}
    ids = metadata['evidence_ids']
    sections, used, explicit, plotted = [], set(), set(), set()
    size = 0

    def append(section):
        nonlocal size
        size += len(section.encode('utf-8'))
        if size > MAX_FILE:
            raise Invalid('成果超过 10 MiB，请缩小范围')
        sections.append(section)

    for index, block in enumerate(metadata['blocks']):
        if not isinstance(block, dict):
            raise Invalid('报告内容块须为对象')
        kind = block.get('type')
        title = text(block['title'], '小标题', 100) if 'title' in block else ''
        if kind == 'paragraph':
            body = f'<p class="prose">{escape(paragraph_text(block, metadata["sources"]))}</p>'
            item = block
        elif kind == 'diagram':
            item = block
            prefix = f'graph{index}'
            graphic = diagram(block, ids, prefix)
            title = title or LAYOUTS[block['layout']]
            svg = canvas(title, LAYOUTS[block['layout']], _origin(item, ids), graphic, [],
                         prefix=prefix, standalone=False)
            body = f'<div class="diagram-scroll" tabindex="0" role="region" aria-label="{escape(title)}">{svg}</div>'
            if 'source_text' in block:
                body += f'<details><summary>用户原文</summary><p class="prose">{escape(block["source_text"])}</p></details>'
        else:
            if kind not in ('table', 'metrics', 'line', 'bar'):
                raise Invalid('报告只支持段落、指标、折线图、柱状图、图谱和表格')
            extra = {'table': (), 'metrics': ('row', 'columns')}.get(kind, ('x', 'y'))
            exact(block, ('type', 'title', 'table', *extra), ('table', *extra))
            name = text(block['table'], '报告表名', 31)
            if name not in by_name:
                raise Invalid('报告中的图表或指标引用了不存在的表')
            used.add(name)
            item = by_name[name]
            title = title or name
            if kind == 'table':
                if name in explicit:
                    raise Invalid('每张表只需展示一次，可由多个图表或指标共同引用')
                explicit.add(name)
                body = _table(item)
            elif kind == 'metrics':
                body = _metrics(item, block)
            else:
                plotted.add(name)
                body = chart(item, block['x'], block['y'], kind, title)
        append(f'<section class="{kind}">{_byline(title, item, ids)}{body}</section>')
    if used != set(by_name):
        raise Invalid('报告中有未引用的表格，请移除或在内容块中引用')
    # 图表总有可查的明细。若已在正文排过表格，不再生成另一份。
    for table in tables:
        if table['name'] in plotted - explicit:
            name = table['name']
            label = _byline(name if name.endswith('明细') else name + ' · 明细', table, ids)
            append(f'<section>{label}{_table(table)}</section>')
    return '<article>' + ''.join(sections) + '</article>'


def _source_notes(source):
    notes = []
    if source.get('status') == 'partial' or source.get('partial') or source.get('complete') is False:
        notes.append('仅覆盖部分资料')
    if source.get('stale') or source.get('cache') == 'stale':
        notes.append('数据可能已过期')
    for key in ('warnings', 'limitations'):
        value = source.get(key)
        if isinstance(value, str) and value:
            notes.append(value)
        elif isinstance(value, list):
            notes.extend(v for v in value if isinstance(v, str) and v)
    if source.get('cache_hit') or source.get('cache') in ('fresh', 'stale'):
        if not any('缓存' in note for note in notes):
            notes.insert(0, '缓存数据')
    return '。'.join(note.rstrip('。') for note in notes)


def _timing(source):
    when = _local_time(source.get('fetched_at') or source.get('observed_at'))
    timing = f'记录时间 · {when}（北京时间）' if when != '未知' else '记录时间未知'
    as_of = source.get('data_as_of') or source.get('as_of')
    return timing + (f' · 数据时点 {as_of}' if as_of else '')


def _sources(tables, metadata):
    references = []
    for eid, source in metadata['sources'].items():
        provider = _provider(source)
        timing = _timing(source)
        notes = _source_notes(source)
        warning = f'<p class="warning">{escape(notes)}</p>' if notes else ''
        references.append(f'<li><strong>{escape(str(provider))}</strong><p>{escape(timing)}</p>{warning}'
                          f'<p class="evidence">证据编号 · {escape(eid)}</p></li>')
    details = []
    for table in tables:
        name = escape(table['name'])
        if table['origin'] == 'user_provided':
            details.append(f'<details><summary>{name} · 用户原文</summary>'
                           f'<p class="prose">{escape(table["source_text"])}</p></details>')
        elif table['origin'] == 'evidence':
            path = escape(' / '.join(table['records_path']))
            keys = '、'.join(f'{_label(c)} ← {escape(c["key"])}' for c in table['columns'])
            number = metadata['evidence_ids'].index(table['evidence_id']) + 1
            details.append(f'<details><summary>{name} · 原始字段</summary>'
                           f'<p>来源 {number} · {path}</p><p>{keys}</p></details>')
    if not references and not details:
        return ''
    items = f'<ol>{"".join(references)}</ol>' if references else ''
    return f'<aside class="sources"><h2>来源与核对</h2>{items}{"".join(details)}</aside>'


def render_svg(tables, metadata):
    block, ids = metadata['blocks'][0], metadata['evidence_ids']
    title = text(block['title'], '图名', 100) if 'title' in block else metadata['title']
    if block['type'] == 'diagram':
        if tables:
            raise Invalid('独立图谱不能附加未引用的表格')
        item = block
        graphic = diagram(block, ids, 'graph')
        kind = LAYOUTS[block['layout']]
    else:
        exact(block, ('type', 'title', 'x', 'y', 'table'), ('x', 'y', 'table'))
        if len(tables) != 1 or tables[0]['name'] != block['table']:
            raise Invalid('独立统计图需要且只引用一张同名表')
        item = tables[0]
        graphic = chart(item, block['x'], block['y'], block['type'], title, standalone=True)
        kind = '折线图' if block['type'] == 'line' else '柱状图'
    notes = [f'生成于 {_local_time(metadata["created_at"])}（北京时间）　完整资料见交付说明']
    if item.get('source_text'):
        notes.append('用户原文见配套交付说明。')
    if item.get('origin') == 'model_analysis' and ids:
        notes.append('标注的来源供核对，模型分析未经独立核验。')
    for i, source in enumerate(metadata['sources'].values(), 1):
        provider = _provider(source)
        status = _source_notes(source)
        notes.append(f'[{i}] {provider}　{_timing(source)}' + (f'　{status}' if status else ''))
    if metadata['limitations']:
        notes.append(metadata['limitations'])
    if sum(len(note) for note in notes) > 12000:
        raise Invalid('图形来源和说明过长，请精简或改用 HTML 报告')
    return canvas(title, kind, _origin(item, ids), graphic, notes, prefix='graph', standalone=True).encode('utf-8')


def render_report(tables, metadata):
    general = metadata['content_kind'] == 'report'
    if general:
        heading = '研究报告'
        sections = _sections(tables, metadata)
        sources = _sources(tables, metadata)
        note = '本报告为生成时的快照。'
        if tables:
            note += '缺失值不会补零。原始字段由程序读取，指标名称和单位由模型编排。'
        if metadata['sources']:
            note += '资料引用仅供核对，模型分析未经逐项验证。'
    else:
        heading = '指数走势'
        sections = ''.join(_index_section(t, metadata['sources'][t['evidence_id']]) for t in tables)
        sources = ''
        note = '本报告为生成时的快照。横轴按自然日排列，仅连接来源返回的相邻有效记录，未核验是否覆盖所有交易日。'
    style_hash = b64encode(sha256(STYLE.encode()).digest()).decode()
    title = escape(metadata['title'])
    limits = escape(metadata['limitations'])
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'sha256-{style_hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title}</title><style>{STYLE}</style></head>
<body><main class="{"report" if general else "index"}"><header><b>火火投研伙伴　/　{heading}</b><h1>{title}</h1>
<p>生成于 {_local_time(metadata['created_at'])}（北京时间）</p></header>
{sections}
<footer><strong>{"报告说明" if general else "数据说明"}</strong><p>{note}</p>
{f"<p>{limits}</p>" if limits else ""}{sources}</footer></main></body></html>'''.encode('utf-8')
