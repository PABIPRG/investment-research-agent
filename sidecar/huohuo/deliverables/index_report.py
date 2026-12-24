"""兼容指数日线的便捷调用，规范两种来源的日期、代码与收盘点位。"""
from datetime import datetime

from ..contracts import Invalid, text

CLOSE_KEYS = ('close', '收盘', '收盘价')


def _daily_point(record, code):
    if not isinstance(record, dict) or any(record.get(k, code) != code for k in ('index_code', '指数代码')):
        raise Invalid('指数日线与所选指数不一致')
    # 新浪和中证的列名不同。若两组字段同时存在，不能静默选取相互冲突的值。
    try:
        dates = {datetime.fromisoformat(record[k]).date().isoformat()
                 for k in ('date', '日期') if k in record}
    except (TypeError, ValueError):
        raise Invalid('指数日线日期缺失或无效') from None
    if len(dates) != 1:
        raise Invalid('指数日线日期缺失或不一致')
    prices = [record[k] for k in CLOSE_KEYS if k in record]
    for value in prices:
        if value is not None and (type(value) not in (int, float) or not 0 <= value < 1e15):
            raise Invalid('指数收盘点位无效，不能绘制走势')
        if value != prices[0]:
            raise Invalid('指数日线收盘点位不一致')
    return dates.pop(), prices[0] if prices else None


def daily_points(data):
    code = text(data.get('index_code'), '指数代码', 50)
    points = [_daily_point(record, code) for record in data['records']]
    if len({day for day, _ in points}) != len(points):
        raise Invalid('指数日线包含重复日期，无法确定当天收盘点位')
    return points


def project_daily_records(data, columns):
    """核对点位单位，仅对选为日期的字段去时间，保留来源顺序和留存原文。"""
    for column in columns:
        if column['key'] in CLOSE_KEYS and (column['type'] != 'number' or column.get('unit') not in (None, '点', '点位')):
            raise Invalid('指数收盘点位须用 number，单位为点，不能按百分比展示')
    date_keys = {c['key'] for c in columns if c['type'] == 'date' and c['key'] in ('date', '日期')}
    return [{**row, **{key: day for key in date_keys if key in row}}
            for row, (day, _) in zip(data['records'], daily_points(data))]


def index_tables(sources):
    tables = []
    for eid, source in sources.items():
        if source.get('tool_id') != 'index_performance_lookup' or source.get('status') != 'ok':
            raise Invalid('HTML 走势报告需要成功的指数表现查询，请先核对指数和日期范围')
        data = source.get('data')
        records = data.get('records') if isinstance(data, dict) else None
        if not isinstance(records, list) or not 2 <= len(records) <= 1000:
            raise Invalid('每份指数证据需要 2 至 1000 条日线记录')
        name = text(data.get('index_name'), '指数名称', 100)
        rows = dict(daily_points(data))
        if sum(value is not None for value in rows.values()) < 2:
            raise Invalid('有效收盘点位不足两个，无法绘制走势')
        tables.append({
            'name': name, 'code': data['index_code'], 'evidence_id': eid,
            'columns': [{'key': 'date', 'label': '日期', 'type': 'date'},
                        {'key': 'close', 'label': '收盘点位', 'type': 'number', 'unit': '点'}],
            'rows': [{'date': day, 'close': rows[day]} for day in sorted(rows)],
        })
    return tables
