"""历史资料可以留存，但只有仍满足当前口径的资料才获得联系资格。"""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from ..market.contracts import UNITS
from ..market.brief_basis import validate_brief_basis
from ..index_quotes import is_index

QUOTE_CONTACT_SECONDS = 180


def fresh_for_contact(document, scope, now, calendar=None):
    raw, data = document.get('raw', {}), document.get('values', {})
    operation = scope['operation']
    at = datetime.fromtimestamp(now, timezone.utc)
    def age(stamp, seconds):
        try:
            parsed = datetime.fromisoformat(stamp)
            return parsed.tzinfo is not None and -60 <= now-parsed.timestamp() <= seconds
        except (ValueError, TypeError): return False
    if operation=='announcements':
        from ..data_plane.filings import validate
        try:
            validate(document,scope)
            return age(document.get("observed_at"),1800)
        except (ValueError,TypeError,KeyError,OverflowError):
            return False
    if operation=='quote_snapshot':
        return age(document.get('data_as_of'),900) and age(document.get('observed_at'),900) and data.get('currency')=='CNY' and data.get('price_unit')=='CNY/share'
    if operation == 'market_brief':
        return age(document.get('observed_at'),300) and calendar is not None and validate_brief_basis(raw, scope['period'], calendar, now=at)['status']=='ok'
    if operation == 'market_quote':
        from .market_sources import market_input, quote_price_usable
        raw = market_input(document)
        rows = data.get('items', [])
        if not quote_price_usable(raw, scope) or data != raw.get('data') or not age(rows[0].get('as_of'), QUOTE_CONTACT_SECONDS):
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


def fresh_for_execution(db, execution_id, document, scope, now, calendar):
    if is_index(scope):
        binding = db.jobs.execution_binding(execution_id)
        if binding and binding['scope_key']:
            # 只认可这项委托当前约定下的开市检查。证据的格式版本不能证明开市。
            from .intraday import approved_state
            check = db.discovery.check(binding['principal'], binding['scope_key'])
            if approved_state(check, scope['operation'], now) != 'open':
                return False
            calendar = None
        elif calendar is None:
            return False
    return fresh_for_contact(document, scope, now, calendar)


def evidence_is_current(db, attempt_id, result, scope, now, calendar=None):
    import json
    ids=result.get('evidence_ids',[])
    if not ids:return False
    for ref in ids:
        row=db.executions.document(ref, attempt_id)
        if not row:return False
        document = json.loads(row[0])
        if is_index(scope):
            from ..execution import digest
            # 只有领取前已绑定的资料才有 initial_quote_event。独立初查也要在
            # 接收结果及真正发送前核对当前点位，避免并发新价到达后旧价仍获权。
            head = db.market.current_index_price(attempt_id, digest(scope), document.get('source'))
            if (not head or not fresh_for_execution(db, head['execution_id'], document, scope, now, calendar)
                    or head[0] != document['values']['items'][0]['price']):
                return False
        elif not fresh_for_contact(document, scope, now, calendar):
            return False
    return True
