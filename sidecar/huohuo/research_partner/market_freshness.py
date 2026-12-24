"""历史资料可以留存，但只有仍满足当前口径的资料才获得联系资格。"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from ..market.contracts import UNITS
from ..market.brief_basis import validate_brief_basis
from ..index_quotes import is_index


def fresh_for_contact(document, scope, now, calendar=None):
    raw, data = document.get('raw', {}), document.get('values', {})
    operation = scope['operation']
    at = datetime.fromtimestamp(now, timezone.utc)
    def age(stamp, seconds):
        try:
            parsed = datetime.fromisoformat(stamp)
            return parsed.tzinfo is not None and -60 <= now-parsed.timestamp() <= seconds
        except (ValueError, TypeError): return False
    if operation=='quote_snapshot':
        return age(document.get('data_as_of'),900) and age(document.get('observed_at'),900) and data.get('currency')=='CNY' and data.get('price_unit')=='CNY/share'
    if operation == 'market_brief':
        return age(document.get('observed_at'),300) and calendar is not None and validate_brief_basis(raw, scope['period'], calendar, now=at)['status']=='ok'
    if operation == 'market_quote':
        from .market_sources import quote_price_usable
        rows = data.get('items', [])
        if not quote_price_usable(raw, scope) or data != raw.get('data') or not age(rows[0].get('as_of'),180):
            return False
        if is_index(scope):
            from .source_adapters import quote_session_date
            from .intraday import session_state
            stamp = datetime.fromisoformat(rows[0]['as_of']).timestamp()
            return (document.get('scope') == scope and document.get('data_as_of') == rows[0]['as_of']
                    and (calendar is None or session_state(now, calendar) == 'open')
                    and stamp <= now and quote_session_date(stamp) is not None and quote_session_date(now) is not None)
        return True
    if raw.get('complete') is not True or raw.get('stale') is not False or raw.get('cache')=='stale': return False
    if operation == 'market_technical':
        try:
            through = datetime.strptime(data['through'], '%Y-%m-%d').date()
            distance = (at.astimezone(ZoneInfo('Asia/Shanghai')).date()-through).days
            return 0<=distance<=4 and data.get('adjustment')=='qfq' and data.get('units',{}).get('close')=='CNY/share' and age(document.get('observed_at'),300)
        except (ValueError, TypeError, KeyError):return False
    if operation == 'news':
        return raw.get('status') in ('ok','empty') and age(document.get('observed_at'),300)
    return False


def evidence_is_current(db, attempt_id, result, scope, now, calendar=None):
    import json
    ids=result.get('evidence_ids',[])
    if not ids or (is_index(scope) and calendar is None):return False
    for ref in ids:
        row=db.execute('SELECT document FROM evidence WHERE id=? AND attempt_id=?',(ref,attempt_id)).fetchone()
        if not row:return False
        document = json.loads(row[0])
        if not fresh_for_contact(document, scope, now, calendar):return False
        if is_index(scope):
            from ..execution import digest
            # 只有领取前已绑定的资料才有 initial_quote_event。独立初查也要在
            # 接收结果及真正发送前核对当前点位，避免并发新价到达后旧价仍获权。
            head = db.execute("""SELECT json_extract(v.document, '$.values.items[0].price')
                FROM attempts a JOIN executions e ON e.id=a.execution_id
                JOIN source_heads h ON h.principal=e.principal
                JOIN source_versions v ON v.event_id=h.event_id
                LEFT JOIN source_checks c ON c.principal=h.principal AND c.scope_key=h.scope_key
                WHERE a.id=? AND h.scope_key=? AND h.source=?
                  AND (c.status IS NULL OR c.status IN ('ok', 'collecting'))""",
                (attempt_id, digest(scope), document.get('source'))).fetchone()
            if not head or head[0] != document['values']['items'][0]['price']:
                return False
    return True
