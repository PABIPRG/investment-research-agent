"""Remove a strategy from the current pool while retaining a recoverable audit snapshot."""
from copy import deepcopy
import json

from ..execution import Conflict, digest
from .legacy import shadow


def deletion_scope(docs, strategy_id):
    """Expose counts and a conflict check, never the personal simulation contents."""
    db = docs.store.repositories
    dependent = {
        "strategy_positions": [dict(r) for r in db.signals.position_snapshot(docs.principal, strategy_id)],
        "strategy_signals": [dict(r) for r in db.signals.signal_snapshot(docs.principal, strategy_id)],
    }
    for collection in ("shadows","shadow_equity","strategy_backtests","gene_archive","events_ledger","evolution_previews"):
        dependent[collection] = {k:v for k,v in docs.all(collection).items()
                                 if strategy_id in k or strategy_id in json.dumps(v,ensure_ascii=False)}
    return {**{k:len(v) for k,v in dependent.items()},"version":digest(dependent)}


def retire_strategy(docs, strategy, stamp):
    from .legacy import gene_archive
    strategy = {**strategy,"status":"retired","revision":strategy["revision"]+1,"updated_at":stamp}
    docs.set("strategies",strategy["id"],strategy)
    gene_archive.archive_record(docs,strategy,reason="user_confirmed_retirement")
    return strategy


def delete_strategy(service, docs, strategy_id, at):
    strategy = docs.get('strategies', strategy_id)
    if not isinstance(strategy, dict):
        raise Conflict('策略已被删除或不存在')
    db = service.store.repositories
    positions = [
        dict(row) for row in db.signals.positions_for_deletion(docs.principal, strategy_id)
    ]
    signals = [
        dict(row) for row in db.signals.signals_for_deletion(docs.principal, strategy_id)
    ]
    docs.set('deleted_strategies', strategy_id, {
        'strategy': deepcopy(strategy),
        'positions': positions,
        'signals': signals,
        'deleted_at': at,
    })

    signal_ids = [row['id'] for row in signals]
    if signal_ids:
        db.notifications.cancel_signals(docs.principal, signal_ids, service.clock())
    db.notifications.cancel_strategy_notifications(service.clock(), docs.principal, strategy_id)
    db.signals.remove_positions(docs.principal, strategy_id)
    db.signals.remove_signals(docs.principal, strategy_id)

    removed_previews = set()
    for key, preview in docs.all('evolution_previews').items():
        if not isinstance(preview, dict):
            continue
        actions = [action for action in preview.get('actions') or [] if isinstance(action, dict)]
        if any(action.get('parent') == strategy_id or action.get('sid') == strategy_id
               for action in actions):
            removed_previews.add(key)
    for key in removed_previews:
        docs.delete('evolution_previews', key)
    for key, value in docs.all('evolution_previews').items():
        if isinstance(value, str) and value in removed_previews:
            docs.delete('evolution_previews', key)

    for key in list(docs.all('shadows')):
        for prefix in ('meta:', 'checkpoint:', 'trades:', 'snapshot:', 'pos:', 'archive:'):
            if not key.startswith(prefix):
                continue
            source = key[len(prefix):].split(':', 1)[0]
            if source == strategy_id:
                docs.delete('shadows', key)
            break

    for day, row in docs.all('shadow_equity').items():
        if not isinstance(row, dict):
            continue
        strategies = dict(row.get('strategies') or {})
        if strategy_id not in strategies:
            continue
        strategies.pop(strategy_id, None)
        if not strategies:
            docs.delete('shadow_equity', day)
            continue
        row['strategies'] = strategies
        row['overall_nav'] = shadow._overall_nav(strategies)
        docs.set('shadow_equity', day, row)

    for collection in ('strategy_backtests', 'gene_archive', 'events_ledger'):
        for key, value in docs.all(collection).items():
            related = key == strategy_id
            if isinstance(value, dict):
                related = related or value.get('strategy_id') == strategy_id
                related = related or value.get('sid') == strategy_id
                related = related or strategy_id in (value.get('parents') or [])
                related = related or json.dumps(value, ensure_ascii=False, sort_keys=True).find(strategy_id) >= 0
            if related:
                docs.delete(collection, key)

    docs.delete('strategies', strategy_id)
    return {
        'strategy_id': strategy_id,
        'name': strategy['name'],
        'archived_snapshot': 'deleted_strategies',
        'positions_removed': len(positions),
        'signals_removed': len(signals),
    }
