"""针对单条策略的只读进化记录。按评估分页，应用回执和预案共用一次评估。"""
import json

from ..contracts import Invalid
from .confirmation import evolution_reason
from .legacy import evolution
from .legacy.runtime import runtime
from .storage import Documents
from .validation import exact

PAGE_SIZE = 3


def present_evolution(view):
    """Normalize only the decoded read projection. Never rewrite stored previews or receipts."""
    for strategy in view['strategies']:
        progress = strategy.get('evolve') or {}
        if progress.get('note'):
            progress['note'] = evolution_reason(progress['note'])
    records = [view['preview'], *view['previews'].values()]
    records.extend((run.get('result') or {}).get('evolution') for run in view['runs'])
    for archive in view['legacy_archive'].values():
        records.extend(archive['evolutions'])
    for record in records:
        for action in (record or {}).get('actions') or []:
            if action.get('reason'):
                action['reason'] = evolution_reason(action['reason'])
    return view


def _related(action, sid):
    if action.get('type') in ('mutate', 'recombine'):
        return sid in (action.get('parent'), action.get('parent_b')) or (
            isinstance(action.get('parents'), list) and sid in action['parents']
        )
    return action.get('sid') == sid


def _action(action):
    fields = ('type', 'from', 'to', 'sid', 'parent', 'parent_b', 'name', 'clears_warning')
    out = {k: action[k] for k in fields if k in action}
    if action.get('reason'):
        out['reason'] = evolution_reason(action['reason'])
    nav = (action.get('fitness') or {}).get('nav')
    if type(nav) in (int, float):
        out['nav'] = nav
    return out


def _events(db, principal, sid, pending):
    # Subjects include pool evaluations and newly created children. A child's creation
    # belongs in its parents' history, not in its own independent evaluations.
    rows = db.execute("""
        SELECT r.id,r.action,r.created_at,r.status,r.result,r.error
        FROM strategy_run_subjects x JOIN strategy_runs r
          ON r.id=x.run_id AND r.principal=x.principal
        WHERE x.principal=? AND x.strategy_id=? AND r.action IN ('evolve','apply')
        ORDER BY r.created_at DESC,r.rowid DESC
    """, (principal, sid))
    receipts = set()
    for row in rows:
        result = json.loads(row['result']) if row['result'] else {}
        record = result.get('evolution') or result
        token = record.get('preview_token')
        completed = row['status'] == 'completed'
        automatic = (result.get('evolution_auto_apply') or {}).get('applied') is True
        applied = completed and isinstance(token, str) and bool(token) and (
            record.get('applied') is True or automatic
        )
        actions = [a for a in record.get('actions') or [] if isinstance(a, dict)]
        own = [a for a in actions if _related(a, sid)]
        if not own and any(a.get('type') in ('mutate', 'recombine') and a.get('sid') == sid for a in actions):
            continue
        if completed and isinstance(token, str) and token:
            # A commit is created after its proposal (rowid breaks equal clock ticks).
            if token in receipts or (not applied and token == pending):
                continue
            if applied:
                receipts.add(token)
        yield row, record, own, applied and bool(own), automatic


def read_evolution_page(service, principal, body):
    exact(body, ('strategy_id', 'evolution_page'), ('changes_only',))
    sid, page = body['strategy_id'], body['evolution_page']
    changes_only = body.get('changes_only', False)
    if type(page) is not int or not 1 <= page <= 2**31 - 1 or type(changes_only) is not bool:
        raise Invalid('请提供有效的进化记录页码与筛选条件')
    with service.store.read_snapshot(), runtime(service.clock):
        docs = Documents(service.store, principal)
        service.owned(docs, sid)
        preview = evolution.current_preview(docs, sid)
        pending = preview.get('preview_token') if preview.get('actions') else None
        offset = (page - 1) * PAGE_SIZE
        total = changed_total = 0
        events = []
        for row, record, actions, changed, automatic in _events(service.store._connect(), principal, sid, pending):
            total += 1
            if changed:
                changed_total += 1
            if changes_only and not changed:
                continue
            position = changed_total if changes_only else total
            if not offset < position <= offset + PAGE_SIZE:
                continue
            events.append({
                'id': row['id'], 'created_at': row['created_at'], 'status': row['status'],
                'action': row['action'], 'error': row['error'], 'changed': changed,
                'automatic': changed and automatic, 'actions': [_action(a) for a in actions],
                'note': evolution_reason(record.get('data_note') or ''),
            })
        return {'strategy_id': sid, 'page': page, 'page_size': PAGE_SIZE, 'changes_only': changes_only,
                'total': total, 'changed_total': changed_total, 'events': events}
