"""策略研究成交的虚拟持仓与通知闭环。

信号来自既有影子验证的确定性成交序列。这里只更新策略自己的模拟仓位，
不写入投资事实、不产生真实成交，也不撤销或覆盖用户持仓。
"""
from __future__ import annotations

import json
from datetime import datetime

from ..contracts import canonical
from ..execution import digest


def execution_policy(strategy):
    value = strategy.get('execution_policy')
    if not isinstance(value, dict):
        # Existing strategies predate automatic paper execution. Never enable a
        # new side effect merely because their stored document omitted the field.
        return {
            'paper_trade': False,
            'signal_notifications': False,
            'evolution_notifications': False,
            'auto_apply_evolution': False,
        }
    return {
        'paper_trade': value.get('paper_trade') is True,
        'signal_notifications': value.get('signal_notifications') is True,
        'evolution_notifications': value.get('evolution_notifications') is True,
        'auto_apply_evolution': value.get('auto_apply_evolution') is True,
    }


def _names(strategy):
    return {
        item['code']: item.get('name') or item['code']
        for item in strategy.get('securities', [])
        if isinstance(item, dict) and isinstance(item.get('code'), str)
    }


def record(service, docs, strategy, day, snapshot, run, evidence):
    """Persist newly observed fills and queue one notification per signal.

    The caller owns the surrounding business transaction. Primary keys and the
    unique signal identity make retries and overlapping background jobs idempotent.
    """
    policy = execution_policy(strategy)
    if not policy['paper_trade']:
        return {'positions': [], 'signals': []}
    db = service.store._connect()
    principal = docs.principal
    stamp = datetime.fromtimestamp(service.clock()).isoformat()
    names = _names(strategy)
    notifications = getattr(service.store, 'notifications', None)
    created = []
    versioned=snapshot.get('definition_version')==2
    names_by_key={x.get('instrument_key'):x['code'] for x in strategy.get('securities',[]) if x.get('instrument_key')}
    for code, state in (snapshot.get('per_symbol') or {}).items():
        if versioned:
            if code not in names_by_key:raise ValueError('影子证券不属于策略身份范围')
            code=names_by_key[code]
            opened=state.get('opened') or {}
            quantity=float(state['quantity'])
            state={**state,'qty':quantity,'equity':state['equity'][-1],
                   'avg_cost':opened.get('invested',0)/quantity if quantity else None,
                   'entry_date':opened.get('entry_date'),'transactions':state['ledger']}
        if not isinstance(state, dict):
            continue
        quantity = float(state.get('qty') or 0.0)
        avg_cost = state.get('avg_cost')
        last_price = state.get('last_close')
        market_value = quantity * float(last_price) if quantity and last_price is not None else 0.0
        db.execute(
            'INSERT INTO strategy_positions('
            'principal,strategy_id,symbol,name,status,quantity,avg_cost,entry_date,last_price,'
            'market_value,cash,equity,signal_intent,track_from,updated_day,updated_at'
            ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) '
            'ON CONFLICT(principal,strategy_id,symbol) DO UPDATE SET '
            'name=excluded.name,status=excluded.status,quantity=excluded.quantity,avg_cost=excluded.avg_cost,'
            'entry_date=excluded.entry_date,last_price=excluded.last_price,market_value=excluded.market_value,'
            'cash=excluded.cash,equity=excluded.equity,signal_intent=excluded.signal_intent,'
            'track_from=excluded.track_from,updated_day=excluded.updated_day,updated_at=excluded.updated_at',
            (
                principal, strategy['id'], code, names.get(code, code),
                'holding' if quantity > 0 else 'flat', round(quantity, 8),
                float(avg_cost) if avg_cost is not None else None, state.get('entry_date'),
                float(last_price) if last_price is not None else None, round(market_value, 4),
                float(state.get('cash') or 0.0), float(state.get('equity') or 0.0),
                int(state.get('signal_intent') or 0), snapshot.get('track_from'), day, service.clock(),
            ),
        )
        for trade in state.get('transactions') or []:
            if (not isinstance(trade, dict) or trade.get('side') not in ('buy', 'sell')
                    or str(trade.get('trade_date')) != day):
                # Historical replay remains visible in backtest/shadow records, but
                # upgrading an existing instance must not flood old fills as alerts.
                continue
            identity = [
                principal, strategy['id'], code, str(trade.get('signal_date')),
                str(trade.get('trade_date')), trade['side'],
            ]
            if versioned:identity.append(snapshot['trajectory_id'])
            signal_id = 'SIG_' + digest(identity)[:32]
            cursor = db.execute(
                'INSERT OR IGNORE INTO strategy_signals('
                'id,principal,strategy_id,strategy_revision,run_id,symbol,name,side,signal_date,'
                'trade_date,price,quantity,before_quantity,after_quantity,realized_pnl,'
                'notification_state,evidence,created_at'
                ') VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                (
                    signal_id, principal, strategy['id'], strategy['revision'], run, code,
                    names.get(code, code), trade['side'], str(trade.get('signal_date')),
                    str(trade.get('trade_date')), float(trade['price']), float(trade['quantity']),
                    float(trade['before_quantity']), float(trade['after_quantity']),
                    float(trade['realized_pnl']) if trade.get('realized_pnl') is not None else None,
                    'pending' if policy['signal_notifications'] else 'disabled',
                    canonical(evidence), service.clock(),
                ),
            )
            if not cursor.rowcount:
                continue
            signal = {
                'id': signal_id,
                'principal': principal,
                'strategy_id': strategy['id'],
                'strategy_name': strategy['name'],
                'strategy_revision': strategy['revision'],
                'run_id': run,
                'symbol': code,
                'name': names.get(code, code),
                'side': trade['side'],
                'signal_date': str(trade.get('signal_date')),
                'trade_date': str(trade.get('trade_date')),
                'price': float(trade['price']),
                'quantity': float(trade['quantity']),
                'before_quantity': float(trade['before_quantity']),
                'after_quantity': float(trade['after_quantity']),
                'realized_pnl': float(trade['realized_pnl']) if trade.get('realized_pnl') is not None else None,
                'created_at': service.clock(),
            }
            if policy['signal_notifications'] and notifications is not None:
                queued = notifications.enqueue_strategy(signal)
                signal['notification_state'] = queued['state']
                signal['notification_channels'] = queued['channels']
                db.execute('UPDATE strategy_signals SET notification_state=? WHERE id=?', (queued['state'], signal_id))
            created.append(signal)
    return {'positions': read_positions(service, principal, strategy['id']), 'signals': created}


def read_positions(service, principal, strategy_id=None):
    db = service.store._connect()
    where = 'principal=?'
    args = [principal]
    if strategy_id is not None:
        where += ' AND strategy_id=?'
        args.append(strategy_id)
    return [dict(row) for row in db.execute(
        'SELECT * FROM strategy_positions WHERE ' + where + ' ORDER BY updated_at DESC,symbol', args
    )]


def read(service, principal, strategy_id=None):
    db = service.store._connect()
    where = 'principal=?'
    args = [principal]
    if strategy_id is not None:
        where += ' AND strategy_id=?'
        args.append(strategy_id)
    signals = []
    for row in db.execute(
        'SELECT * FROM strategy_signals WHERE ' + where + ' ORDER BY created_at DESC,id DESC LIMIT 100',
        args,
    ):
        item = dict(row)
        try:
            item['evidence'] = json.loads(item.get('evidence') or '[]')
        except (TypeError, ValueError):
            item['evidence'] = []
        item['notifications'] = [dict(n) for n in db.execute(
            "SELECT channel,status,detail,attempts,updated_at FROM notification_queue "
            "WHERE source_kind='strategy_signal' AND source_id=? ORDER BY channel",
            (item['id'],),
        )]
        signals.append(item)
    return {'positions': read_positions(service, principal, strategy_id), 'signals': signals}
