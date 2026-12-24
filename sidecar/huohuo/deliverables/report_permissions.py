"""Determine the actual raw inputs of a composed report before reading receipts."""
from ..contracts import Invalid


def projection(spec, *, managed):
    ids = spec['evidence_ids']
    report = spec['content_kind'] == 'report'
    if not report and spec['format'] == 'html':
        return {key: ['index_code', 'index_name', 'date', 'close'] for key in ids}
    tables = spec.get('tables', [])
    if not isinstance(tables, list) or (not report and not tables):
        raise Invalid('原始资料导出需要指定数据表和字段')
    selected = {}
    for table in tables:
        if not isinstance(table, dict) or not isinstance(table.get('columns'), list):
            raise Invalid('原始资料表必须声明列')
        if report and table.get('origin') != 'evidence':
            continue
        eid = table.get('evidence_id')
        if not isinstance(eid, str) or eid not in ids:
            raise Invalid('原始资料表必须引用证据')
        if managed and table.get('records_path') not in (['data','items'], ['data','records'], ['data','rows']):
            raise Invalid('只能导出工具实际保留的资料表，不能引用内部字段')
        for column in table['columns']:
            if not isinstance(column, dict) or not isinstance(column.get('key'), str):
                raise Invalid('资料字段无效')
            selected.setdefault(eid, []).append(column['key'])
    for block in spec.get('blocks', []):
        if not isinstance(block, dict):
            raise Invalid('报告内容块须为对象')
        if block.get('type') == 'paragraph' and block.get('origin') == 'evidence':
            eid, path = block.get('evidence_id'), block.get('field_path')
            if not isinstance(eid, str) or eid not in ids or not isinstance(path, list) or not path:
                raise Invalid('摘录须指定本次证据和原始字段')
            if managed and (len(path) != 2 or path[0] != 'data' or not isinstance(path[1], str)):
                raise Invalid('只能摘录已核实的原始资料字段')
            selected.setdefault(eid, []).append(path[-1])
    return selected


def check_blocks(analysis, blocks):
    # The model chooses labels and even the "user provided" attribution. They
    # cannot serve as an alternate path to publish values from a restricted call.
    for block in blocks:
        for key in ('title', 'text', 'source_text'):
            if key in block:
                analysis.narrative(block[key])
        if block.get('type') != 'diagram':
            continue
        for name in ('nodes', 'edges'):
            items = block.get(name, [])
            if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
                raise Invalid('图谱节点和连线必须为对象列表')
            for item in items:
                for key in ('id', 'from', 'to', 'label', 'group', 'detail'):
                    if key in item:
                        analysis.narrative(item[key])
