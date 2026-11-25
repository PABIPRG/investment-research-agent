"""行情能力到研究证据的唯一适配；数值条件仅消费来源值。"""
import math
from datetime import datetime, timezone
from ..contracts import Invalid, scope as validate_scope
from ..execution import digest
from .contact_rules import METRICS
from ..market.contracts import UNITS

MARKET_OPERATIONS = {'market_quote', 'market_technical', 'news', 'market_brief'}
HOOKS = {'market_quote': 'market.quote_changed', 'market_technical': 'market.technical_changed',
         'news': 'market.news_changed', 'market_brief': 'market.brief_changed'}


def quote_price_usable(raw, scope):
    """价格准入不依赖量比等可选字段；时间、身份、价格和单位仍严格核验。"""
    if raw.get('status') != 'ok' or raw.get('stale') is not False or raw.get('cache') == 'stale':
        return False
    data = raw.get('data')
    if not isinstance(data, dict):
        return False
    rows = data.get('items', [])
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
        return False
    row = rows[0]; value = row.get('price')
    try:
        when = datetime.fromisoformat(row.get('as_of'))
    except (ValueError, TypeError):
        return False
    return (row.get('code') == scope['entity_id'].split(':')[-1] and row.get('time_known') is True
            and when.tzinfo is not None and row.get('stale') is not True and row.get('delayed') is not True
            and type(value) in (int, float) and math.isfinite(value) and value > 0
            and isinstance(row.get('units'), dict) and row['units'].get('price') == 'CNY/share')


def collect_market(scope, market, calendar=None, *, execution_at=None):
    sc = validate_scope(scope)
    code, operation = sc['entity_id'].split(':')[-1], sc['operation']
    requests = {
        'market_quote': {'operation': 'quotes', 'codes': [code]},
        'market_technical': {'operation': 'technical', 'code': code, 'lookback': 120},
        'news': {'operation': 'news', 'code': code, 'limit': 20},
        'market_brief': {'operation': 'brief', 'codes': [code], 'period': sc.get('period')},
    }
    if operation not in requests:
        raise Invalid('不支持的市场资料范围')
    query = requests[operation]
    if operation == 'market_brief' and execution_at is not None:
        response = market.query(query, execution_at=execution_at)
    else:
        response = market.query(query)
    now = datetime.now(timezone.utc).isoformat()
    base = {'schema_version': 1, 'scope': sc, 'observed_at': now, 'method': 'market_v1',
            'source': 'market:' + operation, 'data_as_of': response.get('as_of'),
            'limitations': response.get('warnings', []), 'values': response.get('data', {}),
            'raw': response, 'source_hash': digest(response)}
    if operation == 'market_brief':
        from ..market.brief_basis import validate_brief_basis
        if calendar is None:
            return dict(base, status='unavailable', reason='calendar_unavailable')
        basis = validate_brief_basis(response, sc['period'], calendar)
        if basis['status'] != 'ok':
            return dict(base, status='unavailable', reason=basis['reason'], basis=basis)
        base.update(basis=basis, data_as_of=basis['as_of'])
    empty_news = operation == 'news' and response.get('status') == 'empty'
    if response.get('status') != 'ok' and not empty_news:
        return dict(base, status=response.get('status', 'unavailable'), reason='market_source_unavailable')
    if operation not in {'market_brief', 'market_quote'} and (response.get('stale') is not False or response.get('complete') is not True):
        return dict(base, status='unavailable', reason='market_source_stale_or_partial')
    if operation == 'market_quote':
        if not quote_price_usable(response, sc):
            return dict(base, status='unavailable', reason='market_quote_price_time_or_subject_unavailable')
    document = dict(base, status='ok')
    validate_market_document(document, sc)
    return document


def validate_market_document(document, scope):
    if document.get('scope') != scope or document.get('method') != 'market_v1':
        raise Invalid('行情资料范围或方法不匹配')
    raw = document.get('raw')
    if not isinstance(raw, dict) or document.get('source_hash') != digest(raw):
        raise Invalid('行情资料指纹不匹配')
    is_brief = scope['operation'] == 'market_brief'
    allowed = {'ok','empty'} if scope['operation']=='news' else {'ok'}
    is_quote = scope['operation'] == 'market_quote'
    sectioned = is_brief and raw.get('data', {}).get('brief_schema_version') == 2
    if raw.get('status') not in allowed or (not is_quote and not sectioned and raw.get('complete') is not True) or (not is_brief and raw.get('stale') is not False):
        raise Invalid('缺失或过时行情不能作为新的判断依据')
    if sectioned and any(raw['data'].get(key, {}).get('status') != 'ok' or raw['data'][key].get('complete') is not True for key in ('quotes', 'indices')):
        raise Invalid('简报缺少完整的个股或指数收盘参考')
    if is_brief:
        basis = document.get('basis', {})
        if basis.get('status') != 'ok' or basis.get('basis') != 'closing_reference' or basis.get('period') != scope['period'] or not basis.get('reference_date') or basis.get('as_of') != document.get('data_as_of'):
            raise Invalid('简报缺少程序核验的收盘口径')
    if document.get('values') != raw.get('data'):
        raise Invalid('行情来源值不一致')
    data = raw.get('data', {})
    code = scope['entity_id'].split(':')[-1]
    if scope['operation'] == 'market_quote':
        if not quote_price_usable(raw, scope):
            raise Invalid('行情来源价格、单位、证券或时间无法核对')
    if scope['operation'] == 'market_technical' and data.get('code') != code:
        raise Invalid('技术指标来源证券不匹配')


def content_version(document):
    # observed_at 和缓存命中不是资料变化，不能因轮询本身触发研究。
    def stable(value):
        if isinstance(value, dict):
            return {k: stable({name: item for name, item in v.items() if name not in {'since', 'until'}})
                    if k == 'query_window' and isinstance(v, dict) else
                    [stable({name: item for name, item in source.items() if name != 'count'})
                     for source in v] if k == 'sources' and isinstance(v, list) else stable(v)
                    for k, v in value.items() if k not in {
                'observed_at', 'as_of', 'cache_hit', 'cached', 'fetched_at', 'warnings', 'stale', 'complete',
                'execution_cutoff', 'news_cutoff', 'window'}}
        if isinstance(value, list):
            return [stable(v) for v in value]
        return value
    return digest(stable(document['values']))


def bound_metrics(db, attempt_id, result, scope):
    """从已入库证据取数，覆盖模型自报 metrics；缺字段保持未知。"""
    import json
    output, candidates = {}, []
    for ref in result.get('evidence_ids', []):
        row = db.execute('SELECT document FROM evidence WHERE id=? AND attempt_id=?', (ref, attempt_id)).fetchone()
        if not row:
            continue
        doc = json.loads(row[0])
        if scope['operation']=='quote_snapshot':
            from .source_adapters import validate_quote_document
            validate_quote_document(doc,scope)
        else:validate_market_document(doc, scope)
        values = doc['values']
        if scope['operation']=='quote_snapshot':
            stamp=doc.get('data_as_of')
            values={k:float(values[k]) for k in ('price','change','change_percent')}
        elif scope['operation'] == 'market_quote':
            values = values['items'][0]
            stamp = values.get('as_of')
            # 每个指标单独核验单位；缺字段或错误单位不阻断其他合格指标。
            values = {k: v for k, v in values.items() if k in UNITS and values.get('units', {}).get(k) == UNITS[k]}
        elif scope['operation'] == 'market_technical':
            stamp = values.get('through')
            indicators = values.get('indicators', {})
            values = {'rsi_14': indicators.get('rsi', {}).get('rsi14'),
                      'macd_hist': indicators.get('macd', {}).get('hist')}
        else:
            continue
        try:
            when = datetime.fromisoformat(stamp)
            if scope['operation'] in {'quote_snapshot','market_quote'} and when.tzinfo is None:continue
            candidates.append((when.timestamp() if when.tzinfo else when.toordinal(),ref,values))
        except (ValueError, TypeError):continue
    if not candidates:return output
    latest = max(x[0] for x in candidates)
    selected = [(ref, values) for stamp,ref,values in candidates if stamp==latest]
    # 引用顺序不能改变条件值；同时间不同来源值冲突时保留未知。
    for metric, (_, unit) in METRICS.items():
        numbers = [values.get(metric) for _,values in selected]
        if all(type(v) in (int,float) and math.isfinite(v) for v in numbers) and len(set(numbers))==1:
            output[metric] = {'value':numbers[0], 'unit':unit, 'method_version':'quote_snapshot_v1' if scope['operation']=='quote_snapshot' else 'market_v1',
                              'evidence_refs':sorted({ref for ref,_ in selected})}
    return output
