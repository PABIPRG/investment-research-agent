"""Find reproducible asset-pool examples from the public A-share history feed.

This is a research helper, not a promise of future returns. It writes ignored
local evidence under artifacts/asset-pool-examples/.
"""
import json
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.strategies.history import History
from huohuo.strategies.service import Strategies


START = '2024-12-02'
END = '2026-11-28'
GROUPS = {
    '半导体设备': [
        ('002371', '北方华创'), ('688012', '中微公司'), ('688072', '拓荆科技'),
        ('688037', '芯源微'), ('688120', '华海清科'), ('688082', '盛美上海'),
        ('603690', '至纯科技'), ('300604', '长川科技'), ('688361', '中科飞测'),
        ('300567', '精测电子'),
    ],
    'AI算力': [
        ('603019', '中科曙光'), ('000977', '浪潮信息'), ('688256', '寒武纪'),
        ('688041', '海光信息'), ('300308', '中际旭创'), ('300502', '新易盛'),
        ('601138', '工业富联'), ('002463', '沪电股份'), ('002281', '光迅科技'),
        ('300442', '润泽科技'),
    ],
    '影视传媒': [
        ('300251', '光线传媒'), ('300133', '华策影视'), ('600977', '中国电影'),
        ('601595', '上海电影'), ('002739', '万达电影'), ('000802', '北京文化'),
        ('002292', '奥飞娱乐'), ('300182', '捷成股份'), ('300027', '华谊兄弟'),
        ('300528', '幸福蓝海'),
    ],
}
VARIANTS = [
    ('均线交叉', 'ma_cross', {'fast': 5, 'slow': 20}),
    ('动量', 'momentum', {'n': 10}),
    ('放量突破', 'volume_breakout', {'n': 20, 'vol_mult': 1.5}),
    ('通道突破', 'breakout', {'n': 20}),
    ('RSI反转', 'rsi_reversal', {'n': 14, 'oversold': 30, 'overbought': 70}),
    ('布林反转', 'bollinger', {'n': 20, 'k': 2.0}),
]


def main():
    history = History()
    cache = {}

    def provider(code, start, end):
        if code not in cache:
            cache[code] = history(code, START, END)
        return {
            **cache[code],
            'records': [row for row in cache[code]['records'] if start <= row['date'] <= end],
        }

    root = Path('artifacts/asset-pool-examples')
    root.mkdir(parents=True, exist_ok=True)
    results = []
    with tempfile.TemporaryDirectory(prefix='huohuo-asset-pool-') as temporary:
        core = Mandates(Repository(Path(temporary) / 'examples.sqlite'), 'asset-pool-examples')
        service = Strategies(core.store, history=provider, clock=lambda: datetime(2026, 11, 28, 10, tzinfo=timezone.utc).timestamp())
        sequence = 0
        try:
            for group, securities in GROUPS.items():
                for label, kind, params in VARIANTS:
                    sequence += 1
                    payload = {
                        'name': f'{group}·{label}资产池',
                        'kind': kind,
                        'params': params,
                        'securities': [{'code': code, 'name': name} for code, name in securities],
                        'asset_pool': {
                            'top_n': 3,
                            'rebalance_days': 5,
                            'ranking_days': 20,
                            'weighting': 'equal',
                        },
                        'rationale': f'{group}候选按统一{label}规则过滤，再按20日动量换股；仅研究模拟',
                        'direction': '利好',
                    }
                    key = f'example-{sequence}'
                    preview = service.prepare('owner', 'examples', {
                        'request_key': key, 'action': 'create', 'payload': payload,
                    })
                    created = service.commit('owner', 'examples', {
                        'preview_id': preview['preview_id'], 'request_key': key,
                    })['strategy']
                    preview = service.prepare('owner', 'examples', {
                        'request_key': key + '-backtest',
                        'action': 'backtest',
                        'payload': {
                            'strategy_id': created['id'],
                            'revision': created['revision'],
                            'start_date': START,
                            'end_date': END,
                        },
                    })
                    receipt = service.commit('owner', 'examples', {
                        'preview_id': preview['preview_id'],
                        'request_key': key + '-backtest',
                    })
                    strategy = receipt['strategy']
                    report = strategy.get('backtest') or {}
                    out_nav = (((report.get('extended_backtest') or {}).get('equity_curve') or {}).get('out') or {}).get('nav') or []
                    recent_5d = (
                        (out_nav[-1] / out_nav[-6] - 1) * 100
                        if len(out_nav) >= 6 and out_nav[-6] else None
                    )
                    row = {
                        'run_status': receipt['run']['status'],
                        'run_error': receipt['run'].get('error'),
                        'group': group,
                        'variant': label,
                        'strategy_id': strategy['id'],
                        'rule': strategy['kind'],
                        'params': strategy['params'],
                        'candidates': len(securities),
                        'top_n': 3,
                        'rebalance_days': 5,
                        'ranking_days': 20,
                        'verification_status': strategy['verification_status'],
                        'thresholds_pass': report.get('thresholds_pass'),
                        'in_sample_trades': (report.get('in_sample') or {}).get('n_evaluated'),
                        'out_sample_trades': (report.get('out_of_sample') or {}).get('n_evaluated'),
                        'out_sample_win_rate_pct': (report.get('out_of_sample') or {}).get('win_rate_pct'),
                        'out_sample_avg_trade_pct': (report.get('out_of_sample') or {}).get('avg_simulated_return_pct'),
                        'in_sample_return_pct': ((report.get('in_sample') or {}).get('portfolio') or {}).get('portfolio_return_pct'),
                        'out_sample_return_pct': ((report.get('out_of_sample') or {}).get('portfolio') or {}).get('portfolio_return_pct'),
                        'out_sample_max_drawdown_pct': ((report.get('out_of_sample') or {}).get('portfolio') or {}).get('portfolio_max_drawdown_pct'),
                        'recent_5_trading_day_return_pct': round(recent_5d, 4) if recent_5d is not None else None,
                    }
                    results.append(row)
                    print(json.dumps(row, ensure_ascii=False))
                    if row['run_status'] != 'completed':
                        continue
            report = {
                'status': 'completed',
                'direction': '公开 A 股日线历史回测；仅做多、等权、不含费用/滑点/涨跌停约束；不代表未来收益',
                'window': [START, END],
                'generated_at': datetime.now(timezone.utc).isoformat(),
                'results': results,
                'profitable_passed': [
                    row for row in results
                    if row['verification_status'] == 'passed'
                    and (row['out_sample_return_pct'] or 0) > 0
                    and (row['out_sample_avg_trade_pct'] or 0) > 0
                ],
            }
            (root / 'report.json').write_text(
                json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8'
            )
        finally:
            core.store.close()


if __name__ == '__main__':
    main()
