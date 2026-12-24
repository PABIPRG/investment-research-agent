"""成果取值规则。模型只能选择留存字段，不能覆盖证据值。"""
from ..contracts import Invalid, text
from .index_report import project_daily_records

MAX_FILE = 10 * 1024 * 1024


def exact(value, allowed, required=()):
    if not isinstance(value, dict) or set(value) - set(allowed) or set(required) - set(value):
        raise Invalid('成果参数缺失或包含未允许字段')


def field_path(value, path):
    if not isinstance(path, list) or len(path) > 8 or any(not isinstance(k, str) or not k or len(k) > 100 for k in path):
        raise Invalid('来源字段路径无效')
    for key in path:
        if isinstance(value, dict) and key in value:
            value = value[key]
        else:
            raise Invalid('来源中不存在指定字段；不能猜测或补造')
    return value


def report_field(sources, eid, path, columns=()):
    if not isinstance(eid, str) or eid not in sources:
        raise Invalid('报告引用的证据未在本次成果中声明')
    if not isinstance(path, list) or not path or path[0] not in ('data', 'values'):
        raise Invalid('报告须从来源的 data 或 values 中选择字段')
    source = sources[eid]
    value = field_path(source, path)
    # 检索结果可能回显查询参数，不能把它们当成命中记录中的字段。
    if path[0] == 'data':
        selected = {path[1]} if len(path) > 1 else {c['key'] for c in columns}
        echoes = {'keyword', 'query', 'params', 'search_text'}
        if source.get('tool_id') in ('fund_lookup', 'security_lookup', 'convertible_bond_lookup', 'index_lookup'):
            echoes.update(('code', 'name'))
        if echoes & selected:
            raise Invalid('查询条件不能当作原始记录，请从实际匹配的记录中选取字段')
    if path[-1] == 'summary' and any(c['type'] == 'percent' and c['key'] == 'change_pct' for c in columns):
        raise Invalid('摘要 change_pct 是百分数，请使用 number，单位填 %，不能再次乘以 100')
    if columns and source.get('tool_id') == 'index_performance_lookup' and path == ['data', 'records']:
        if not isinstance(value, list) or source.get('status') != 'ok':
            raise Invalid('绘制指数日线需要成功查询的记录')
        return project_daily_records(source['data'], columns)
    return value


def select_columns(table, keys):
    columns = {col['key']: col for col in table['columns']}
    if (not isinstance(keys, list) or not 1 <= len(keys) <= 4
            or any(not isinstance(k, str) or k not in columns for k in keys) or len(set(keys)) != len(keys)):
        raise Invalid('每组指标或图表须选择一至四个不同的已声明列')
    return [columns[key] for key in keys]


def paragraph_text(block, sources):
    fields = ('type', 'title', 'origin')
    if block.get('origin') == 'evidence':
        exact(block, (*fields, 'evidence_id', 'field_path'), ('evidence_id', 'field_path'))
        value = report_field(sources, block['evidence_id'], block['field_path'])
    elif block.get('origin') in ('user_provided', 'model_analysis'):
        exact(block, (*fields, 'text'), ('text',))
        value = block['text']
    else:
        raise Invalid('请注明段落是原始摘录、用户提供还是模型分析')
    return text(value, '段落正文', 16000)
