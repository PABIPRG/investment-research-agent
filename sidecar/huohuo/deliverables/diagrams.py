"""结构化产业链、关系与流程图，布局和箭头全部由程序绘制。"""
from collections import Counter, defaultdict
from dataclasses import dataclass

from ..contracts import Invalid, text
from .fields import exact
from .vector import COLORS, INK, MUTED, PAPER, TEAL, label, measure, rect, wrap, xml

LAYOUTS = {'industry_chain': '产业链图谱', 'relationship': '关系图', 'flowchart': '流程图'}
CARD = 304


@dataclass
class Card:
    title: list
    detail: list
    tag: list
    shape: str
    height: int
    x: int = 0
    y: int = 0
    rank: int = 0


def _reference(item, ids):
    if 'evidence_id' not in item:
        return ''
    eid = item['evidence_id']
    if not isinstance(eid, str) or eid not in ids:
        raise Invalid('图中引用的证据未在本次成果中声明')
    return f'[{ids.index(eid)+1}]'


def _check(block, ids):
    exact(block, ('type', 'title', 'layout', 'nodes', 'edges', 'origin', 'source_text'),
          ('layout', 'nodes', 'origin'))
    layout, nodes, edges = block['layout'], block['nodes'], block.get('edges', [])
    if not isinstance(layout, str) or layout not in LAYOUTS:
        raise Invalid('请选择产业链图谱、关系图或流程图')
    if block['origin'] == 'user_provided':
        text(block.get('source_text'), '用户原文', 16000)
    elif block['origin'] != 'model_analysis' or 'source_text' in block:
        raise Invalid('图形仅接受模型分析或附原文的用户资料整理，不能冒充原始数据')
    if not isinstance(nodes, list) or not 1 <= len(nodes) <= 40 or not isinstance(edges, list) or len(edges) > 64:
        raise Invalid('每图需要 1 至 40 个节点，最多 64 条连线')
    records = {}
    for node in nodes:
        exact(node, ('id', 'label', 'detail', 'shape', 'group', 'evidence_id'), ('id', 'label'))
        key = text(node['id'], '节点编号', 48)
        if key != key.strip() or key in records:
            raise Invalid('节点编号不能重复或含首尾空白')
        for field, limit in [('label', 80), ('detail', 180), ('group', 28)]:
            if field in node:
                text(node[field], '节点文字', limit)
        if node.get('shape', 'step') not in ('step', 'decision', 'terminal'):
            raise Invalid('图形节点仅支持步骤、判断和起止')
        _reference(node, ids)
        records[key] = node
    seen = set()
    for edge in edges:
        exact(edge, ('from', 'to', 'label', 'inferred', 'evidence_id'), ('from', 'to'))
        if any(not isinstance(edge[k], str) or edge[k] not in records for k in ('from', 'to')):
            raise Invalid('连线两端需要已声明的节点')
        if 'label' in edge:
            text(edge['label'], '连线说明', 64)
        pair = edge['from'], edge['to'], edge.get('label')
        if pair[0] == pair[1] or pair in seen or not isinstance(edge.get('inferred', False), bool):
            raise Invalid('不允许自指、重复连线或无效的推断标记')
        seen.add(pair)
        _reference(edge, ids)
    return records, edges


def _layers(records, edges, grouped):
    if grouped:
        groups = defaultdict(list)
        for key, node in records.items():
            if 'group' not in node:
                raise Invalid('产业链分组时每个节点都需注明所属环节')
            groups[node['group']].append(key)
        return list(groups), list(groups.values())
    # 优先按依赖分层。循环中先放置入度最小的节点，回边保留并走图的外侧。
    inputs = {key: set() for key in records}
    for edge in edges:
        inputs[edge['to']].add(edge['from'])
    layers = []
    while inputs:
        layer = [key for key, parents in inputs.items() if not parents]
        if not layer:
            layer = [min(inputs, key=lambda key: len(inputs[key]))]
        for key in layer:
            del inputs[key]
        for parents in inputs.values():
            parents.difference_update(layer)
        layers.append(layer)
    return [], layers


def _card(node, ids, grouped):
    shape = node.get('shape', 'step')
    width = CARD - 44 if shape != 'decision' else CARD * .52
    title = wrap(node['label'], width, 19)
    detail = wrap(node.get('detail', ''), width, 15) if node.get('detail') else []
    tag = ' '.join(s for s in ('' if grouped else node.get('group'), _reference(node, ids)) if s)
    tags = wrap(tag, width, 13) if tag else []
    height = len(tags)*19 + len(title)*26 + len(detail)*21 + (6 if detail else 0)
    return Card(title, detail, tags, shape, max(78, height + 34) if shape != 'decision' else height*2 + 38)


def _draw_card(c):
    color = COLORS[c.rank % len(COLORS)]
    x, y, h = c.x, c.y, c.height
    center = x + CARD//2
    if c.shape == 'decision':
        shape = (f'<path d="M{center} {y} L{x+CARD} {y+h/2} L{center} {y+h} L{x} {y+h/2} Z" '
                 'stroke="#aa6b14" stroke-width="2" fill="#fff6df"/>')
    elif c.shape == 'terminal':
        shape = rect(x, y, CARD, h, '#e1f5f0', min(40, h//2), TEAL)
    else:
        shape = rect(x, y, CARD, h, PAPER, 12, '#b7c9cf') + rect(x, y+16, 4, h-32, color, 2)
    lines = [(s, 13, color, 19) for s in c.tag] + [(s, 19, INK, 26) for s in c.title]
    lines += [(s, 15, MUTED, 21) for s in c.detail]
    top = y + (h - sum(v[3] for v in lines) - (6 if c.detail else 0)) / 2
    for i, (s, size, ink, step) in enumerate(lines):
        if c.detail and i == len(c.tag) + len(c.title):
            top += 6
        shape += label(center, top + size, s, size, ink, bold=size == 19, anchor='middle')
        top += step
    return shape


def _place(cards, layers, groups, vertical, gaps):
    headers = []
    start = 0
    if groups:
        titles = [wrap(s, CARD - 68, 17) for s in groups]
        start = 49 + max(len(lines) for lines in titles)*23
    along, across = 0, 0
    if vertical:
        across = max(len(layer) for layer in layers) * (CARD + 28) - 28
    for rank, layer in enumerate(layers):
        if rank:
            along += gaps[rank-1]
        if groups:
            ink = COLORS[rank % len(COLORS)]
            headers.append(rect(along, 0, CARD, start-19, ink, 10))
            headers.append(label(along+18, 32, f'{rank+1:02}', 14, PAPER, bold=True))
            for i, line in enumerate(titles[rank]):
                headers.append(label(along+51, 33+i*23, line, 17, PAPER, bold=True))
        height = max(cards[key].height for key in layer)
        cross = (across - len(layer)*(CARD+28) + 28)//2 if vertical else start
        for key in layer:
            card = cards[key]
            if vertical:
                card.x, card.y, card.height = cross, along, height
                cross += CARD + 28
            else:
                card.x, card.y = along, cross
                cross += card.height + 18
        if not vertical:
            across = max(across, cross-18)
        along += height if vertical else CARD
    return along, across, ''.join(headers)


def _ports(cards, edges, vertical):
    """同一侧多条连线按另一端的位置分开，避免多对多关系共用箭头。"""
    ends = defaultdict(list)
    for i, edge in enumerate(edges):
        for side, other in (('from', 'to'), ('to', 'from')):
            target = cards[edge[other]]
            ends[edge[side], side].append((target.x if vertical else target.y, i))
    ports = {}
    for (key, side), group in ends.items():
        c = cards[key]
        distance, span = (c.height, CARD) if vertical else (CARD, c.height)
        start, cross = (c.y, c.x) if vertical else (c.x, c.y)
        spacing = min(40, span * .6 / max(1, len(group)-1))
        for j, (_, i) in enumerate(sorted(group)):
            offset = (j - (len(group)-1)/2) * spacing
            inset = abs(offset) * distance / span if c.shape == 'decision' else 0
            edge_at = start + (distance - inset if side == 'from' else inset)
            ports[i, side] = (edge_at, cross + span/2 + offset)
    return ports


def _links(cards, edges, gaps, vertical, across, ids, prefix):
    paths, tags, legend = [], [], []
    for i, color in enumerate(('#547181', '#a26812')):
        paths.append(f'<defs><marker id="{prefix}-arrow{i}" markerWidth="9" markerHeight="9" viewBox="0 0 10 10" '
                     'refX="9" refY="5" orient="auto" markerUnits="userSpaceOnUse">'
                     f'<path d="M0 0 L10 5 L0 10 Z" fill="{color}"/></marker></defs>')

    def point(a, b):
        return (b, a) if vertical else (a, b)

    ports = _ports(cards, edges, vertical)
    # 对交叉关系另列出起止节点，即使未写说明也不会把交叉点看成连接点。
    crossings = set()
    adjacent = defaultdict(list)
    for i, edge in enumerate(edges):
        a, b = cards[edge['from']], cards[edge['to']]
        if b.rank == a.rank + 1:
            v, v2 = ports[i, 'from'][1], ports[i, 'to'][1]
            for j, previous, target in adjacent[a.rank]:
                if (v - previous) * (v2 - target) < 0:
                    crossings.update((i, j))
            adjacent[a.rank].append((i, v, v2))
    occupied = []
    columns = Counter()
    outside = across
    for i, edge in enumerate(edges):
        a, b = cards[edge['from']], cards[edge['to']]
        u, v = ports[i, 'from']
        end, v2 = ports[i, 'to']
        exit_at, entry_at = (a.y+a.height, b.y) if vertical else (a.x+CARD, b.x)
        if b.rank == a.rank + 1:
            route = [(u, v), (exit_at+14, v), (entry_at-14, v2), (end-2, v2)]
            anchor = point((exit_at+entry_at)/2, (v+v2)/2)
        else:
            # 跨层、同层与回边绕过中间的节点。经过首尾层时，预留画布内边距。
            outside += 34
            left = exit_at + 16 + 8*columns[a.rank]
            right = entry_at - 16 - 8*columns[b.rank-1]
            columns[a.rank] += 1
            columns[b.rank-1] += 1
            route = [(u, v), (left, v), (left, outside), (right, outside), (right, v2), (end-2, v2)]
            anchor = point((left+right)/2, outside)
        inferred = edge.get('inferred', False)
        color = '#a26812' if inferred else '#547181'
        dash = ' stroke-dasharray="6 4"' if inferred else ''
        path = ' '.join(f'{x:g},{y:g}' for x, y in (point(*p) for p in route))
        caption = ' '.join(filter(None, (edge.get('label'), '推断' if inferred else '', _reference(edge, ids))))
        relation = ''.join(a.title) + ' → ' + ''.join(b.title) + ('　' + caption if caption else '')
        paths.append(f'<polyline points="{path}" fill="none" stroke="{color}" stroke-width="2" '
                     f'stroke-linejoin="round" marker-end="url(#{prefix}-arrow{int(inferred)})"{dash}>'
                     f'<title>{xml(relation)}</title></polyline>')
        if i in crossings:
            legend.append(relation)
            continue
        if not caption:
            continue
        x, y = anchor
        width = int(measure(caption)*14) + 18
        limit = 132 if vertical else gaps[a.rank]-16
        if (width > limit or '\n' in caption or abs(x) < width/2 or (vertical and x + width/2 > across)
                or any(abs(x-px) < (pw+width)/2 + 6 and abs(y-py) < 27 for px, py, pw in occupied)):
            legend.append(relation)
            continue
        occupied.append((x, y, width))
        tags.append(rect(x-width/2, y-12, width, 24, '#f3f7fa', 6))
        tags.append(label(x, y+5, caption, 14, color, bold=True, anchor='middle'))
    return ''.join(paths + tags), legend, outside


def diagram(block, ids, prefix):
    records, edges = _check(block, ids)
    chain = block['layout'] == 'industry_chain'
    groups, layers = _layers(records, edges, chain and any('group' in node for node in records.values()))
    vertical = block['layout'] == 'flowchart' or (not chain and len(layers) > 5)
    # 关系图中的孤立节点同样保留。分组产业链按输入环节排布，不添加未经声明的关系。
    cards = {key: _card(node, ids, bool(groups)) for key, node in records.items()}
    for rank, layer in enumerate(layers):
        for key in layer:
            cards[key].rank = rank
    channels = Counter()
    for edge in edges:
        a, b = cards[edge['from']].rank, cards[edge['to']].rank
        if b != a + 1:
            channels[a] += 1
            channels[b-1] += 1
    gaps = defaultdict(lambda: 76 if vertical else 130)
    for i, count in channels.items():
        gaps[i] = max(gaps[i], 40 + 16*count)
    along, across, headers = _place(cards, layers, groups, vertical, gaps)
    links, legend, outside = _links(cards, edges, gaps, vertical, across, ids, prefix)
    before, after = 8*channels[-1], 8*channels[len(layers)-1]
    width, height = (outside, along+before+after) if vertical else (along+before+after, outside)
    dx, dy = (0, before) if vertical else (before, 0)
    body = ''.join(_draw_card(c) for c in cards.values())
    drawing = f'<g transform="translate({dx} {dy})">{links}{headers}{body}</g>'
    if legend:
        height += 22
        for item in legend:
            for line in wrap(item, width-20, 15):
                height += 22
                drawing += label(4, height, line, 15, MUTED)
        height += 6
    return width, height, drawing
