"""旧策略导入；完整运行包恢复谱系、影子、模拟仓位和历史信号，但不重发通知。"""
from copy import deepcopy
from datetime import date

from ..contracts import Invalid
from ..execution import digest
from ..strategies.validation import VERSIONS, definition
from .facts import rows


RUNTIME_COLLECTIONS = (
    'strategy_backtests',
    'shadows',
    'shadow_equity',
    'evolution_previews',
    'gene_archive',
    'events_ledger',
)
STATUSES = {'candidate', 'active', 'retired', 'rejected'}
VERIFICATION = {'insufficient', 'passed', 'not_passed'}
POLICY_FIELDS = (
    'paper_trade',
    'signal_notifications',
    'evolution_notifications',
    'auto_apply_evolution',
)


def _has_runtime(collections):
    shadows = collections.get('shadows')
    shadow_equity = collections.get('shadow_equity')
    evolution = collections.get('evolution_previews')
    return (
        isinstance(shadow_equity, dict)
        and bool(shadow_equity)
        and (
            isinstance(shadows, dict) and bool(shadows)
            or isinstance(evolution, dict) and bool(evolution)
        )
    )


def _execution_policy(record):
    source = record.get('execution_policy')
    source = source if isinstance(source, dict) else {}
    return {name: source.get(name) is True for name in POLICY_FIELDS}


def _runtime_record(record, payload, source_id, strategy_id, imported_at):
    status = record.get('status') if record.get('status') in STATUSES else 'candidate'
    verification = record.get('verification_status')
    if verification not in VERIFICATION:
        verification = 'insufficient'
    revision = record.get('revision')
    if type(revision) is not int or revision < 1:
        revision = 1
    result = {
        **payload,
        'id': strategy_id,
        'revision': revision,
        'status': status,
        'verification_status': verification,
        'backtest': deepcopy(record.get('backtest')) if isinstance(record.get('backtest'), dict) else {},
        'source': 'legacy_import_restore',
        'source_refs': [],
        'source_evidence_ids': [],
        'legacy_source_id': source_id,
        'created_at': imported_at,
        'updated_at': imported_at,
        'execution_policy': _execution_policy(record),
        'evolve': deepcopy(record.get('evolve')) if isinstance(record.get('evolve'), dict)
        else {'state': 'active', 'tier': 1},
    }
    if isinstance(record.get('gene'), dict):
        result['gene'] = deepcopy(record['gene'])
    for key in ('generation', 'parents', 'lineage'):
        if key in record:
            result[key] = deepcopy(record[key])
    for key in ('source_refs', 'source_evidence_ids'):
        if key in record:
            result['legacy_' + key] = deepcopy(record[key])
    if record.get('definition_version') != 2:
        # Keep old-v1 trajectories on the legacy calculation path instead of
        # silently relabelling them with the current v2 engine identity.
        for key in (*VERSIONS, 'rule_semantics'):
            result.pop(key, None)
    return result


def _candidate_record(payload, source_id, strategy_id, revision, imported_at):
    return {
        **payload,
        'id': strategy_id,
        'revision': revision,
        'status': 'candidate',
        'verification_status': 'insufficient',
        'backtest': {},
        'source': 'legacy_import',
        'source_refs': [],
        'source_evidence_ids': [],
        'legacy_source_id': source_id,
        'created_at': imported_at,
        'updated_at': imported_at,
        'evolve': {'state': 'active', 'tier': 1},
    }


def _map_value(value, key_map):
    if isinstance(value, dict):
        return {key: _map_value(child, key_map) for key, child in value.items()}
    if isinstance(value, list):
        return [_map_value(child, key_map) for child in value]
    return key_map.get(value, value) if isinstance(value, str) else value


def _map_evolution(document, key_map):
    result = deepcopy(document)
    actions = []
    for action in result.get('actions') or []:
        if not isinstance(action, dict):
            continue
        item = deepcopy(action)
        for key in ('parent', 'sid', 'strategy_id'):
            if item.get(key) in key_map:
                item[key] = key_map[item[key]]
        if isinstance(item.get('parents'), list):
            item['parents'] = [key_map.get(value, value) for value in item['parents']]
        actions.append(item)
    result['actions'] = actions
    result['restored_from_legacy'] = True
    return result


def _map_shadow_key(key, key_map):
    if not isinstance(key, str):
        return key
    for prefix in ('meta:', 'checkpoint:', 'trades:', 'snapshot:', 'pos:'):
        if not key.startswith(prefix):
            continue
        body = key[len(prefix):]
        source, separator, suffix = body.partition(':')
        target = key_map.get(source)
        if not target:
            return key
        return prefix + target + (separator + suffix if separator else '')
    return key


def _latest_shadow_day(shadow_equity):
    days = []
    for key in shadow_equity:
        try:
            days.append(date.fromisoformat(str(key)))
        except ValueError:
            continue
    return max(days).isoformat() if days else None


def _runtime_data(collections, key_map, strategy_by_id, imported_at):
    mapped = {}
    for name in RUNTIME_COLLECTIONS:
        source = collections.get(name)
        if not isinstance(source, dict):
            continue
        target = {}
        if name == 'shadows':
            for key, document in source.items():
                target[_map_shadow_key(key, key_map)] = _map_value(document, key_map)
        elif name == 'shadow_equity':
            for day, document in source.items():
                if not isinstance(document, dict):
                    continue
                item = deepcopy(document)
                item['strategies'] = {
                    key_map[source_id]: _map_value(snapshot, key_map)
                    for source_id, snapshot in (document.get('strategies') or {}).items()
                    if source_id in key_map
                }
                target[str(day)] = item
        elif name == 'evolution_previews':
            for key, document in source.items():
                if not isinstance(document, dict):
                    continue
                # Pending work is never executable after migration. Applied and
                # terminal records remain available as evolution history.
                if document.get('preview_status') in ('pending', 'applying', 'failed'):
                    continue
                target['legacy:' + str(key)] = _map_evolution(document, key_map)
        elif name == 'gene_archive':
            for key, document in source.items():
                target[key_map.get(key, key)] = _map_value(document, key_map)
        else:
            for key, document in source.items():
                target[str(key)] = _map_value(document, key_map)
        mapped[name] = target

    positions = []
    signals = []
    latest_day = _latest_shadow_day(mapped.get('shadow_equity', {})) or imported_at[:10]
    for key, state in mapped.get('shadows', {}).items():
        if not isinstance(key, str) or not key.startswith('pos:') or not isinstance(state, dict):
            continue
        _, strategy_id, symbol = key.split(':', 2)
        strategy = strategy_by_id.get(strategy_id)
        if not strategy:
            continue
        securities = [item for item in strategy.get('securities', []) if isinstance(item, dict)]
        names = {item['code']: item.get('name') or item['code'] for item in securities}
        matched = next(
            (item for item in securities
             if symbol in (item.get('code'), item.get('instrument_key'))),
            None,
        )
        position_symbol = matched['code'] if matched else symbol
        position_name = (matched.get('name') if matched else None) or names.get(
            position_symbol, position_symbol,
        )
        quantity = float(state.get('qty') or 0)
        last_price = state.get('last_close')
        positions.append({
            'strategy_id': strategy_id,
            'symbol': position_symbol,
            'name': position_name,
            'status': 'holding' if quantity > 0 else 'flat',
            'quantity': quantity,
            'avg_cost': state.get('avg_cost'),
            'entry_date': state.get('entry_date'),
            'last_price': last_price,
            'market_value': quantity * float(last_price) if quantity and last_price is not None else 0.0,
            'cash': float(state.get('cash') or 0.0),
            'equity': float(state.get('equity') or 0.0),
            'signal_intent': int(state.get('signal_intent') or 0),
            'track_from': state.get('track_from')
            or (mapped.get('shadows', {}).get('meta:' + strategy_id) or {}).get('track_from')
            or latest_day,
            'updated_day': latest_day,
        })
        for trade in state.get('transactions') or []:
            if not isinstance(trade, dict):
                continue
            required = ('side', 'signal_date', 'trade_date', 'price', 'quantity',
                        'before_quantity', 'after_quantity')
            if trade.get('side') not in ('buy', 'sell') or any(trade.get(key) is None for key in required):
                continue
            signals.append({
                'strategy_id': strategy_id,
                'symbol': position_symbol,
                'name': position_name,
                'side': trade['side'],
                'signal_date': str(trade['signal_date']),
                'trade_date': str(trade['trade_date']),
                'price': float(trade['price']),
                'quantity': float(trade['quantity']),
                'before_quantity': float(trade['before_quantity']),
                'after_quantity': float(trade['after_quantity']),
                'realized_pnl': trade.get('realized_pnl'),
            })
    return {'collections': mapped, 'positions': positions, 'signals': signals}


def map_strategies(collections, existing, rule, resolver, at):
    strategy_collections = collections.get('strategies', {})
    source = strategy_collections.get('strategies', {})
    if not isinstance(source, dict) or len(source) > 100:
        raise Invalid('旧策略集合须为最多 100 项的对象')
    runtime_mode = _has_runtime(strategy_collections)
    normalized = {}
    key_map = {}
    conflicts = 0
    skipped = 0
    for old_id, record in source.items():
        if not isinstance(record, dict):
            raise Invalid('旧策略记录必须是对象')
        symbols = record.get('symbols')
        rows(symbols, '策略证券', 3 if not isinstance(record.get('asset_pool'), dict) else 20)
        securities = []
        for symbol in symbols:
            if isinstance(symbol, str):
                securities.append({'code': symbol, 'name': resolver(symbol) or '证券名称待补全'})
            elif isinstance(symbol, dict):
                securities.append({
                    'code': symbol.get('code'),
                    'name': symbol.get('name') or resolver(symbol.get('code')) or '证券名称待补全',
                })
            else:
                raise Invalid('旧策略证券格式无效')
        payload = definition({
            'name': record.get('name') or '迁入策略 ' + old_id,
            'kind': record.get('kind'),
            'params': record.get('params') or {},
            'securities': securities,
            'rationale': record.get('rationale') or record.get('reason')
            or '旧策略规则迁入；需在当前实例重新验证',
            'direction': record.get('direction') or '其他',
            **({'asset_pool': record['asset_pool']} if isinstance(record.get('asset_pool'), dict) else {}),
        })
        strategy_id = 'STR_' + digest({
            'legacy_id': old_id,
            'kind': payload['kind'],
            'params': payload['params'],
            'symbols': payload['symbols'],
            'direction': payload['direction'],
            'asset_pool': payload.get('asset_pool'),
        })[:24]
        normalized[old_id] = (record, payload, strategy_id)
        key_map[old_id] = strategy_id

    result = []
    strategy_by_id = {}
    for old_id, (record, payload, strategy_id) in normalized.items():
        revision = record.get('revision')
        revision = revision if type(revision) is int and revision > 0 else 1
        if strategy_id in existing:
            conflicts += 1
            if rule == 'keep_local':
                skipped += 1
                continue
            revision = max(revision, existing[strategy_id].get('revision', 0) + 1)
        item = (_runtime_record(record, payload, old_id, strategy_id, at)
                if runtime_mode else _candidate_record(payload, old_id, strategy_id, revision, at))
        item['revision'] = revision
        result.append(item)
        strategy_by_id[strategy_id] = item

    for item in result:
        source_record = source.get(item['legacy_source_id']) or {}
        parent = source_record.get('mutated_from') or source_record.get('parent')
        if parent in key_map:
            item['mutated_from'] = key_map[parent]
        elif parent:
            item['legacy_parent_id'] = parent
        if 'parents' in source_record:
            item['parents'] = [
                key_map.get(value, value) for value in source_record.get('parents') or []
            ]
        if 'lineage' in source_record:
            item['lineage'] = _map_value(source_record['lineage'], key_map)

    runtime = _runtime_data(strategy_collections, key_map, strategy_by_id, at) if result else {
        'collections': {}, 'positions': [], 'signals': [],
    }
    derived = sum(bool(item.get('mutated_from')) for item in result)
    shadow_dates = len(runtime['collections'].get('shadow_equity', {}))
    evolved = sum(
        1 for document in runtime['collections'].get('evolution_previews', {}).values()
        if document.get('preview_status') == 'applied'
    )
    restore = {
        'mode': 'complete' if runtime_mode and result else 'candidate',
        'imported_at': at,
        'shadow_days': shadow_dates,
        'evolutions': evolved,
        'derived_strategies': derived,
        'positions': len(runtime['positions']),
        'signals': len(runtime['signals']),
    }
    if runtime_mode:
        for item in result:
            strategy_id = item['id']
            item_shadow_days = sum(
                1 for document in runtime['collections'].get('shadow_equity', {}).values()
                if isinstance(document, dict)
                and isinstance((document.get('strategies') or {}).get(strategy_id), dict)
                and (document['strategies'][strategy_id].get('nav') or 0) > 0
            )
            item_evolutions = sum(
                1 for document in runtime['collections'].get('evolution_previews', {}).values()
                if document.get('preview_status') == 'applied'
                and any(
                    action.get('sid') == strategy_id or action.get('parent') == strategy_id
                    for action in document.get('actions') or []
                    if isinstance(action, dict)
                )
            )
            item['restore'] = {
                **restore,
                'shadow_days': item_shadow_days,
                'evolutions': item_evolutions,
                'derived_strategies': sum(
                    1 for child in result if child.get('mutated_from') == strategy_id
                ),
                'positions': sum(
                    1 for position in runtime['positions']
                    if position['strategy_id'] == strategy_id
                ),
                'signals': sum(
                    1 for signal in runtime['signals']
                    if signal['strategy_id'] == strategy_id
                ),
                'legacy_source_id': item['legacy_source_id'],
            }
    return result, {
        'incoming': len(source),
        'added': len(result),
        'conflicts': conflicts,
        'skipped': skipped,
        'runtime_restored': runtime_mode and bool(result),
        'derived_strategies': derived,
        'shadow_days': shadow_dates,
        'evolutions': evolved,
        'positions': len(runtime['positions']),
        'signals': len(runtime['signals']),
    }, runtime
