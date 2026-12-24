"""静态 SVG。数值、坐标、颜色编号由已校验的表推导。"""
from datetime import date, timedelta
from decimal import Decimal
from html import escape
from math import ceil, floor

from ..contracts import Invalid
from .fields import select_columns
from .vector import COLORS, MUTED, label, measure, rect, wrap


def display(value, column):
    if value is None:
        return '缺失'
    if column['type'] == 'percent':
        number = format(Decimal(str(value)) * 100, 'f')
        return (number.rstrip('0').rstrip('.') if '.' in number else number) + '%'
    return str(value)


def unit(column):
    return '%' if column['type'] == 'percent' else column.get('unit', '')


def _axis(low, high):
    # 极窄区间会让相邻刻度舍入为同一个浮点数。只放宽纵轴，明细保留原值。
    low, high = Decimal(str(low)), Decimal(str(high))
    magnitude = max(abs(low), abs(high))
    if not magnitude:
        return [Decimal(v) for v in ('-1', '-0.5', '0', '0.5', '1')]
    if high - low < magnitude * Decimal('1e-8'):
        padding = magnitude * Decimal('.005')
        low, high = low - padding, high + padding
    target = (high - low) / 4
    scale = Decimal(1).scaleb(target.adjusted())
    step = next(m * scale for m in (1, 2, Decimal('2.5'), 5, 10) if m * scale >= target)
    return [i * step for i in range(floor(low / step), ceil(high / step) + 1)]


def _calendar(start, days):
    # 刻度用自然日定位。独立的百分比坐标让窄屏上的文字保持原有比例。
    guides, labels = [], []
    for i in range(5):
        if i not in (0, 4) and days < 8:
            continue
        offset = round(days * i / 4)
        day = start + timedelta(days=offset)
        position = f'{offset / days:.4%}'
        anchor = {0: 'start', 4: 'end'}.get(i, 'middle')
        kind = 'minor' if i in (1, 3) else 'mid' if i == 2 else 'edge'
        if anchor == 'middle':
            guides.append(f'<line class="{kind}" x1="{position}" x2="{position}" y1="0" y2="300" '
                          'vector-effect="non-scaling-stroke"/>')
        label = day.isoformat() if anchor != 'middle' or days > 365 else day.strftime('%m-%d')
        labels.append(f'<text x="{position}" y="15" text-anchor="{anchor}" class="{kind}">{label}</text>')
    return ''.join(guides), ''.join(labels)


def _lines(xs, values, position, index):
    paths, points = [], []

    def segment():
        if len(points) == 1:
            # 重复端点让缺值之间孤立的有效点也有可见的圆形线帽。
            points.append(points[0])
        if points:
            dash = ('none', '8 4', '3 4', '10 4 2 4')[index]
            paths.append(f'<polyline class="s{index}" points="{" ".join(points)}" vector-effect="non-scaling-stroke" '
                         f'fill="none" stroke="{COLORS[index]}" stroke-width="3" stroke-dasharray="{dash}" '
                         'stroke-linecap="round" stroke-linejoin="round"/>')
            points.clear()

    for x, value in zip(xs, values):
        if value is None:
            segment()
        else:
            points.append(f'{x:.3f},{position(value):.3f}')
    segment()
    return ''.join(paths)


def _bars(xs, values, position, index, count):
    zero = position(0)
    step = 1000 / len(xs) * .72 / count
    width = step * .86
    bars = []
    for x, value in zip(xs, values):
        if value is None:
            continue
        left = x + (index - (count - 1) / 2) * step - width / 2
        y = position(value)
        bars.append(f'<rect class="s{index}" fill="{COLORS[index]}" x="{left:.4f}" width="{width:.4f}" '
                    f'y="{min(y, zero):.4f}" height="{abs(zero - y):.4f}"/>')
        if value == 0:
            bars.append(f'<line class="zero s{index}" stroke="{COLORS[index]}" stroke-width="3" '
                        f'x1="{left:.4f}" x2="{left+width:.4f}" '
                        f'y1="{zero:.4f}" y2="{zero:.4f}" vector-effect="non-scaling-stroke"/>')
    return ''.join(bars)


def _vector_plot(columns, axis, labels, dates, shapes, missing, kind, x_note):
    """独立图与 HTML 使用同一份坐标、缺口和刻度。文字单独排版，不随图形拉伸。"""
    width = max(1000, 130 * len(labels) if not dates else 0)
    left = int(max(measure(v) for v in axis)*16) + 22
    elements = []
    top = 0
    for i, column in enumerate(columns):
        caption = column['label'] + (f'（{unit(column)}）' if unit(column) else '')
        for j, line in enumerate(wrap(caption, width-50, 17)):
            if not j:
                elements.append(rect(left, top+7, 23, 8, COLORS[i], 2))
            elements.append(label(left+34, top+17, line, 17, COLORS[i], bold=True))
            top += 26
    top += 26
    for i, value in enumerate(axis):
        y = top + i * 360 / (len(axis)-1)
        elements.append(label(left-14, y+5, value, 16, MUTED, anchor='end'))
        elements.append(rect(left, y, width, 1.5, '#8a9da5' if value in ('0', '0%') else '#d5e0e5'))
    elements.append(f'<g transform="translate({left} {top}) scale({width/1000} 1.2)">{shapes}</g>')
    bottom = top + 394
    if dates:
        # 只标注序列中的日期，跳过挤在同一位置的中间刻度。
        days = (dates[-1] - dates[0]).days
        last = 0
        for i in sorted({round(j*(len(dates)-1)/4) for j in range(5)}):
            x = width * (dates[i] - dates[0]).days / days
            anchor = 'start' if i == 0 else 'end' if i == len(dates)-1 else 'middle'
            if anchor == 'middle' and (x-last < 175 or width-x < 175):
                continue
            elements.append(label(left+x, bottom, dates[i].isoformat(), 15, MUTED, anchor=anchor))
            last = x
    else:
        depth = 0
        for i, value in enumerate(labels):
            lines = wrap(str(value), width / len(labels) - 14, 15)
            depth = max(depth, len(lines))
            for j, line in enumerate(lines):
                elements.append(label(left+(i+.5)*width/len(labels), bottom+j*21, line, 15, MUTED, anchor='middle'))
        bottom += 21*(depth-1)
    bottom += 12
    for line in wrap(x_note, width, 15):
        bottom += 22
        elements.append(label(left, bottom, line, 15, MUTED))
    if missing:
        bottom += 35
        note = '缺失处折线断开' if kind == 'line' else '缺失处留空，零值标短线'
        elements.append(label(left, bottom, f'{missing} 个值缺失 · {note}', 15, MUTED))
    return left + width, bottom + 6, ''.join(elements)


def chart(table, x, keys, kind, title, *, index_report=False, standalone=False):
    horizontal = select_columns(table, [x])[0]
    columns = select_columns(table, keys)
    if x in keys or horizontal['type'] == 'percent':
        raise Invalid('横轴须是不同于数值列的日期或类别')
    if (any(c['type'] not in ('number', 'percent') for c in columns)
            or len({(c['type'], unit(c)) for c in columns}) != 1):
        raise Invalid('同一图中的数值列须为相同类型、相同单位，请分图展示')
    if len({c['label'].strip() for c in columns}) != len(columns):
        raise Invalid('同一图中不同数列须有可区分的名称')
    rows = table['rows']
    by_date = horizontal['type'] == 'date'
    calendar = by_date and kind == 'line'
    if len(rows) > (1000 if calendar else 60):
        raise Invalid('日期折线图最多 1000 条记录，按类别绘图最多 60 项，请缩小范围')
    labels = [row[x].strip() if isinstance(row[x], str) else row[x] for row in rows]
    if any(isinstance(v, str) and len(v) > 100 for v in labels):
        raise Invalid('分类标签最多 100 个字符，请选择简短的横轴列，长文本可以保留在表格中')
    if any(v is None or v == '' for v in labels) or len(set(labels)) != len(labels):
        raise Invalid('横轴日期或类别不能缺失或重复')
    if by_date:
        rows = sorted(rows, key=lambda row: row[x])
        labels = [row[x] for row in rows]
    series = [[row[c['key']] for row in rows] for c in columns]
    minimum = 2 if kind == 'line' else 1
    if any(sum(v is not None for v in values) < minimum for values in series):
        raise Invalid('每条折线至少需要两个有效值，每组柱至少需要一个有效值')
    all_values = [v for values in series for v in values if v is not None]
    if kind == 'bar':
        all_values.append(0)
    ticks = _axis(min(all_values), max(all_values))

    def position(v):
        return (ticks[-1] - Decimal(str(v))) / (ticks[-1] - ticks[0]) * 300

    if calendar:
        dates = [date.fromisoformat(value) for value in labels]
        days = (dates[-1] - dates[0]).days
        xs = [(d - dates[0]).days / days * 1000 for d in dates]
        guides, dates_text = _calendar(dates[0], days)
        caption = f'<svg width="100%" height="20" aria-hidden="true">{dates_text}</svg>'
    else:
        xs = [(i + .5) * 1000 / len(rows) for i in range(len(rows))]
        guides = ''
        caption = ''.join(f'<span>{escape(str(v))}</span>' for v in labels)
    grid = ''.join(f'<line class="{"baseline" if v == 0 else "grid"}" x1="0" x2="1000" '
                   f'y1="{position(v):.4f}" y2="{position(v):.4f}" vector-effect="non-scaling-stroke"/>' for v in ticks)
    shapes = ''.join(_lines(xs, values, position, i) if kind == 'line'
                     else _bars(xs, values, position, i, len(series)) for i, values in enumerate(series))
    factor = 100 if columns[0]['type'] == 'percent' else 1
    tick_values = [v * factor for v in reversed(ticks)]
    tick_text = [f'{value:,.10g}{"%" if factor == 100 else ""}'
                 for value in (float(v) if abs(v) >= Decimal('1e-300') or not v else v for v in tick_values)]
    missing = sum(v is None for values in series for v in values)
    name = horizontal['label'] + (f'（{unit(horizontal)}）' if unit(horizontal) else '')
    x_note = f'横轴 · {name}，' + ('按自然日排列' if calendar else '按类别等距排列')
    if standalone:
        return _vector_plot(columns, tick_text, labels, dates if calendar else None, shapes, missing, kind, x_note)
    axis = ''.join(f'<span>{value}</span>' for value in tick_text)
    legend, note = '', ''
    if not index_report:
        legend = ''.join(f'<span class="s{i}">{escape(c["label"])}</span>' for i, c in enumerate(columns))
        units = f'单位 · {escape(unit(columns[0]))}' if unit(columns[0]) else ''
        legend = f'<div class="legend">{legend}<small>{units}</small></div>'
        if missing:
            note = f'{missing} 个值缺失，' + ('折线在此断开' if kind == 'line' else '缺值留空，零值用基线上的短线标出')
        if calendar or horizontal['type'] == 'number':
            note = escape(x_note) + '。' + note
        if note:
            note = f'<p class="chart-note">{note}</p>'
    aria = escape(title + ('折线图' if kind == 'line' else '柱状图'))
    return f'''{legend}<div class="chart-scroll" tabindex="0" role="region" aria-label="{aria}">
<figure class="{"calendar" if calendar else "category"}">
<div class="scale">{axis}</div>
<svg class="plot" viewBox="0 0 1000 300" preserveAspectRatio="none" role="img" aria-label="{aria}，数值详见明细">
{grid}{guides}{shapes}</svg><figcaption>{caption}</figcaption></figure></div>{note}'''
