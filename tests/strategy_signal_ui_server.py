"""Isolated strategy signal UI fixture: real API/SQLite, synthetic paper fill."""
import json
import sys
import threading
from datetime import datetime, timezone
from pathlib import Path

from huohuo.server import Service
from huohuo.strategies.service import Strategies
from huohuo.strategies.signals import record
from huohuo.strategies.storage import Documents


config = json.loads(Path(sys.argv[1]).read_text())
principal = config['principal']
clock = datetime(2025, 10, 8, 18, tzinfo=timezone.utc).timestamp()


def history(code, start, end):
    return {
        'records': [
            {'date': '2025-09-30', 'open': 100, 'high': 102, 'low': 99, 'close': 101, 'volume': 100000},
            {'date': '2025-10-08', 'open': 105, 'high': 108, 'low': 104, 'close': 107, 'volume': 120000},
        ],
        'source': 'synthetic:strategy-signal-ui',
        'adjustment': 'qfq',
    }


with Service(config) as service:
    strategies = Strategies(service.mandates.store, history=history, clock=lambda: clock)
    service.strategies = strategies
    service.research_tools.strategies = strategies
    service.mandates.notifications.save(
        principal,
        {
            'expected_revision': 0,
            'enabled': True,
            'timezone': 'Asia/Shanghai',
            'quiet_hours': None,
            'channels': ['app'],
            'external': {},
        },
    )
    strategy_id = 'STR_signal_ui_fixture'
    strategy = {
        'id': strategy_id,
        'name': '茅台趋势陪伴',
        'kind': 'momentum',
        'params': {'n': 10},
        'securities': [{'code': '600519', 'name': '贵州茅台'}],
        'symbols': ['600519'],
        'rationale': '合成行情验证策略信号、虚拟持仓和提醒闭环',
        'direction': '利好',
        'revision': 1,
        'status': 'active',
        'verification_status': 'insufficient',
        'backtest': {'reason': '合成的端到端界面校验，不代表真实收益'},
        'evolve': {'state': 'active', 'tier': 1},
        'execution_policy': {'paper_trade': True, 'signal_notifications': True},
        'created_at': '2025-09-30T10:00:00+00:00',
        'updated_at': '2025-10-08T10:00:00+00:00',
    }
    snapshot = {
        'track_from': '2025-09-30',
        'per_symbol': {
            '600519': {
                'qty': 100,
                'entry_price': 105,
                'entry_date': '2025-10-08',
                'avg_cost': 105,
                'cash': 0,
                'last_close': 107,
                'equity': 10700,
                'signal_intent': 1,
                'transactions': [
                    {
                        'symbol': '600519',
                        'side': 'buy',
                        'signal_date': '2025-09-30',
                        'trade_date': '2025-10-08',
                        'price': 105,
                        'quantity': 100,
                        'before_quantity': 0,
                        'after_quantity': 100,
                        'realized_pnl': None,
                    }
                ],
            }
        },
    }
    with service.mandates.store.transaction():
        docs = Documents(service.mandates.store, principal)
        docs.set('strategies', strategy_id, strategy)
        record(strategies, docs, strategy, '2025-10-08', snapshot, 'SRN_signal_ui_fixture', [{'source': 'synthetic'}])
    service.mandates.notifications.tick()

    def stop():
        sys.stdin.buffer.read()
        service.shutdown()

    threading.Thread(target=stop, daemon=True).start()
    print('ready: synthetic strategy signal UI fixture', flush=True)
    service.serve_forever(poll_interval=0.1)
