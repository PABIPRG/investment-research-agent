"""行情能力到研究证据的唯一适配；数值条件仅消费来源值。"""
import copy
import math
from datetime import datetime, timezone
from ..contracts import Invalid, canonical, scope as validate_scope
from ..execution import digest
from ..index_quotes import index_for, is_index
from .contact_rules import METRICS, QUOTE_METRICS
from ..market.contracts import UNITS

MARKET_OPERATIONS = {'market_quote', 'market_technical', 'news', 'announcements', 'market_brief'}
HOOKS = {'market_quote': 'market.quote_changed', 'market_technical': 'market.technical_changed',
         'announcements': 'company.announcements_changed',
         'news': 'market.news_changed', 'market_brief': 'market.brief_changed'}
EVIDENCE_BUDGET = 95_000


def _brief_document_bounded(document):
    """Keep a useful brief below the core evidence bound without hiding gaps."""
    doc = copy.deepcopy(document)
    raw = doc.get('raw') if isinstance(doc.get('raw'), dict) else {}
    data = raw.get('data') if isinstance(raw.get('data'), dict) else {}
    warnings = list(doc.get('limitations') or [])
    limited = False

    def note(message):
        nonlocal limited
        limited = True
        if message not in warnings:
            warnings.append(message)

    def size():
        return len(canonical(doc).encode('utf-8'))

    def trim_news(section, maximum):
        payload = section.get('data') if isinstance(section, dict) else None
        if not isinstance(payload, dict):
            return
        omitted = 0
        for field, field_maximum in (('items', maximum), ('candidates', max(2, maximum // 5))):
            rows = payload.get(field)
            if isinstance(rows, list) and len(rows) > field_maximum:
                omitted += len(rows) - field_maximum
                payload[field] = rows[:field_maximum]
        if omitted:
            payload['output_truncated'] = True
            payload['omitted_count'] = int(payload.get('omitted_count') or 0) + omitted
            section['complete'] = False
            note(f'资料条目超过单次证据上限，已保留前 {maximum} 条并标记覆盖不完整。')

    def trim_technical_bars(maximum):
        changed = False
        for section in (data.get('technical') or {}).values():
            payload = section.get('data') if isinstance(section, dict) else None
            bars = payload.get('bars') if isinstance(payload, dict) else None
            if not isinstance(bars, list) or len(bars) <= maximum:
                continue
            changed = True
            omitted = len(bars) - maximum
            payload['bars'] = bars[-maximum:] if maximum else []
            payload['bars_omitted'] = int(payload.get('bars_omitted') or 0) + omitted
            payload['bars_truncated'] = True
            section['complete'] = False
        return changed

    def omit_technical_bars():
        changed = False
        for section in (data.get('technical') or {}).values():
            payload = section.get('data') if isinstance(section, dict) else None
            bars = payload.get('bars') if isinstance(payload, dict) else None
            if not isinstance(bars, list) or not bars:
                continue
            changed = True
            payload['bars_omitted'] = int(payload.get('bars_omitted') or 0) + len(bars)
            payload.pop('bars', None)
            payload['bars_truncated'] = True
            section['complete'] = False
        return changed

    if size() > EVIDENCE_BUDGET:
        trim_news(data.get('news'), 30)
        for section in (data.get('directed_news') or {}).values():
            trim_news(section, 5)
    if size() > EVIDENCE_BUDGET:
        trim_news(data.get('news'), 10)
        industry = data.get('industry_context')
        payload = industry.get('data') if isinstance(industry, dict) else None
        if isinstance(payload, dict) and isinstance(payload.get('items'), list):
            chosen, seen = [], set()
            for key in ('top_by_change', 'bottom_by_change', 'top_by_net_flow'):
                for row in payload.get(key) or []:
                    board = row.get('board') if isinstance(row, dict) else None
                    if board and board not in seen:
                        seen.add(board)
                        chosen.append(row)
            payload['items'] = chosen[:15]
            payload['items_truncated'] = True
            note('行业明细为控制证据大小仅保留强弱与资金流排行榜涉及板块。')
    if size() > EVIDENCE_BUDGET:
        news = data.get('news')
        items = ((news or {}).get('data') or {}).get('items') if isinstance(news, dict) else None
        if isinstance(items, list):
            shortened = False
            for item in items:
                content = item.get('content') if isinstance(item, dict) else None
                if isinstance(content, str) and len(content) > 120:
                    shortened = True
                    item['content'] = str(item.get('content') or '')[:120]
                    item['content_truncated'] = True
            if shortened:
                note('新闻正文为控制证据大小已分别截短，标题、时间和链接保留。')
    if size() > EVIDENCE_BUDGET:
        if trim_technical_bars(60):
            note('技术日线明细为控制证据大小仅保留最近 60 根，指标结论保留。')
    if size() > EVIDENCE_BUDGET:
        trim_news(data.get('news'), 5)
        for section in (data.get('directed_news') or {}).values():
            trim_news(section, 3)
    if size() > EVIDENCE_BUDGET:
        industry = data.get('industry_context')
        payload = industry.get('data') if isinstance(industry, dict) else None
        if isinstance(payload, dict):
            payload.pop('items', None)
            payload['items_omitted'] = True
            note('行业全量明细未写入本条证据，仅保留强弱与资金流排行榜。')
    for maximum in (20, 5):
        if size() <= EVIDENCE_BUDGET:
            break
        if trim_technical_bars(maximum):
            note(f'技术日线明细为控制证据大小仅保留最近 {maximum} 根，指标结论保留。')
    if size() > EVIDENCE_BUDGET and omit_technical_bars():
        note('技术日线明细未写入本条证据，指标结论保留。')
    if limited:
        raw['complete'] = False
        doc['partial'] = True
    doc['values'] = data
    raw['data'] = data
    doc['raw'] = raw
    doc['source_hash'] = digest(raw)
    doc['limitations'] = warnings
    return doc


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
    index = index_for(scope)
    if is_index(scope):
        if not index or row.get('index_id') != index.entity_id or raw.get('delayed') is True:
            return False
        source = row.get('source')
        if (source not in ('eastmoney', 'sina') or raw.get('source') != source
                or row.get('source_symbol') != (index.secid if source == 'eastmoney' else index.symbol)
                or raw.get('as_of') != row.get('as_of')):
            return False
    elif (row.get('index_id') or ('instrument_key' in row and
            row['instrument_key'] != scope['exchange'] + ':' + scope['entity_id'].split(':')[-1])):
        return False
    code = index.code if index else scope['entity_id'].split(':')[-1]
    return (row.get('code') == code and row.get('time_known') is True
            and when.tzinfo is not None and row.get('stale') is not True and row.get('delayed') is not True
            and type(value) in (int, float) and math.isfinite(value) and value > 0
            and isinstance(row.get('units'), dict) and row['units'].get('price') == ('point' if index else 'CNY/share'))


def collect_market(scope, market, calendar=None, *, execution_at=None):
    sc = validate_scope(scope)
    code, operation = sc['entity_id'].split(':')[-1], sc['operation']
    if operation=="announcements":
        raise Invalid("公告核对需要已授权的披露清单来源")
    requests = {
        'market_quote': {'operation': 'quotes', 'codes': [code]},
        'market_technical': {'operation': 'technical', 'code': code, 'lookback': 120},
        'news': {'operation': 'news', 'code': code, 'limit': 20},
        'market_brief': {'operation': 'brief', 'codes': [code], 'period': sc.get('period')},
    }
    if operation not in requests:
        raise Invalid('不支持的市场资料范围')
    query = requests[operation]
    index = index_for(sc)
    if index:
        query.update(asset_scope='index', codes=[index.code])
    if operation == 'market_brief' and execution_at is not None:
        response = market.query(query, execution_at=execution_at)
    else:
        response = market.query(query)
    now = datetime.now(timezone.utc).isoformat()
    base = {'schema_version': 1, 'scope': sc, 'observed_at': now, 'method': 'market_v1',
            'source': 'market:' + operation, 'data_as_of': response.get('as_of'),
            'limitations': response.get('warnings', []), 'values': response.get('data', {}),
            'raw': response, 'source_hash': digest(response),
            'partial': response.get('status') == 'ok' and response.get('complete') is not True}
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
    if operation == 'market_brief':
        document = _brief_document_bounded(document)
    validate_market_document(document, sc)
    return document


def quote_evidence_fields(row, requested):
    """Keep the receipt and the compact quote on the same unit-checked projection."""
    fields = ["price"]
    units = row.get("units", {})
    if units.get("price") == "point":
        return fields
    for key in requested:
        if key == "price" or (key not in QUOTE_METRICS and key != "previous_close"):
            continue
        value = row.get(key)
        if type(value) in (int, float) and math.isfinite(value) and units.get(key) == UNITS[key]:
            fields.append(key)
    return fields


def price_evidence(document, requested=("price",)):
    """Keep the verified threshold inputs, never a provider response or its extra fields."""
    validate_market_document(document,document["scope"])
    row = document["values"]["items"][0]
    metrics = quote_evidence_fields(row, requested)
    fields = ("name","code","time_known","as_of","delayed","source", *metrics)
    if is_index(document["scope"]):
        fields += ("index_id", "source_symbol")
    quote = {k:row[k] for k in fields if k in row}
    quote["units"] = {key:row["units"][key] for key in metrics}
    values = {"items":[quote]}
    return {k:v for k,v in document.items() if k not in ("raw","limitations")} | {
        "schema_version":2, "values":values, "source_hash":digest([document["scope"],values])}


def market_input(document):
    if document.get("schema_version") == 2 and document.get("scope",{}).get("operation") == "market_quote":
        if ("raw" in document or document.get("status") != "ok"
                or document.get("source_hash") != digest([document["scope"],document.get("values")])):
            return {}
        raw = {"data":document["values"], "status":"ok", "stale":False}
        if is_index(document["scope"]):
            items = document["values"].get("items", [])
            if not isinstance(items, list) or len(items) != 1 or not isinstance(items[0], dict):
                return {}
            raw.update(source=items[0].get("source"), as_of=items[0].get("as_of"))
        return raw
    return document.get("raw",{})


def validate_market_document(document, scope):
    if scope.get("operation")=="announcements":
        from ..data_plane.filings import validate
        return validate(document,scope)
    if document.get('scope') != scope or document.get('method') != 'market_v1':
        raise Invalid('行情资料范围或方法不匹配')
    raw = market_input(document)
    if (not isinstance(raw, dict) or not raw or
            ("raw" in document and document.get('source_hash') != digest(raw))):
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
    if is_index(scope) and (document.get('source') != 'market:market_quote'
                            or document.get('data_as_of') != raw.get('as_of')):
        raise Invalid('指数行情来源或时间不一致')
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
        row = db.executions.document(ref, attempt_id)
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
            units = {'price': 'point'} if is_index(scope) else UNITS
            values = {k: v for k, v in values.items() if k in units and values.get('units', {}).get(k) == units[k]}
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
        if metric == 'price' and is_index(scope):
            unit = 'point'
        numbers = [values.get(metric) for _,values in selected]
        if all(type(v) in (int,float) and math.isfinite(v) for v in numbers) and len(set(numbers))==1:
            output[metric] = {'value':numbers[0], 'unit':unit, 'method_version':'quote_snapshot_v1' if scope['operation']=='quote_snapshot' else 'market_v1',
                              'evidence_refs':sorted({ref for ref,_ in selected})}
    return output
