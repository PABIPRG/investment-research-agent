"""Dynamic asset-pool simulation and evolution-bound regression."""
import math
import tempfile
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from huohuo.contracts import Invalid
from huohuo.execution import Repository
from huohuo.mandates import Mandates
from huohuo.strategies import asset_pool as pools
from huohuo.strategies.legacy import evolution_03
from huohuo.strategies.legacy import strategies as calc
from huohuo.strategies.service import Strategies


def rows(slope):
    start = date(2025, 1, 1)
    result = []
    for index in range(280):
        close = 20 + slope * index + 2 * math.sin(index / 9)
        day = (start + timedelta(days=index)).isoformat()
        result.append({
            'date': day, 'open': close - .05, 'high': close + .5, 'low': close - .6,
            'close': close, 'volume': 100000 + index * 100,
        })
    return result


class AssetPoolTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.now = datetime(2025, 10, 8, tzinfo=timezone.utc).timestamp()
        self.repo = Repository(Path(self.tmp.name) / 'asset-pool.sqlite')
        self.core = Mandates(self.repo, 'asset-pool-tests')
        self.history = {
            '600001': rows(.11),
            '600002': rows(.08),
            '600003': rows(.06),
            '600004': rows(.04),
            '600005': rows(.02),
        }
        self.service = Strategies(
            self.core.store,
            history=lambda code, start, end: {
                'records': [row for row in self.history[code] if start <= row['date'] <= end],
                'source': 'synthetic:asset-pool-tests',
                'adjustment': 'qfq',
            },
            clock=lambda: self.now,
        )
        self.request = 0

    def tearDown(self):
        self.core.store.close()
        self.tmp.cleanup()

    def payload(self, count, pool=True):
        value = {
            'name': '半导体动态资产池' if pool else '半导体固定篮子',
            'kind': 'momentum',
            'params': {'n': 5},
            'securities': [
                {'code': f'{600000 + index:06d}', 'name': f'合成半导体{index}'}
                for index in range(1, count + 1)
            ],
            'direction': '利好',
            'rationale': '合成资产池验证，不代表真实收益',
        }
        if pool:
            value['asset_pool'] = {
                'top_n': min(2, count), 'rebalance_days': 5,
                'ranking_days': 10, 'weighting': 'equal',
            }
        return value

    def command(self, action, payload):
        self.request += 1
        key = f'asset-pool-{self.request}'
        preview = self.service.prepare('alice', 'chat', {
            'request_key': key, 'action': action, 'payload': payload,
        })
        return self.service.commit('alice', 'chat', {
            'preview_id': preview['preview_id'], 'request_key': key,
        })

    def test_dynamic_pool_backtest_selects_and_rebalances_multiple_symbols(self):
        created = self.command('create', self.payload(5))['strategy']
        self.assertEqual(created['asset_pool']['top_n'], 2)
        result = self.command('backtest', {
            'strategy_id': created['id'], 'revision': created['revision'],
            'start_date': '2025-01-01', 'end_date': '2025-10-01',
        })
        report = result['strategy']['backtest']
        self.assertEqual(report['asset_pool']['candidate_count'], 5)
        self.assertGreater(report['in_sample']['portfolio']['portfolio_return_pct'], 0)
        self.assertGreater(report['out_of_sample']['portfolio']['portfolio_return_pct'], 0)
        self.assertGreaterEqual(report['out_of_sample']['n_evaluated'], 4)
        self.assertTrue(report['extended_backtest']['rebalances'])
        selected = report['extended_backtest']['rebalances'][-1]['selected']
        self.assertGreaterEqual(len(selected), 1)
        self.assertLessEqual(len(selected), 2)

    def test_fixed_basket_still_limits_three_but_pool_supports_twenty(self):
        with self.assertRaisesRegex(Invalid, '固定篮子'):
            self.service.prepare('alice', 'chat', {
                'request_key': 'fixed-four', 'action': 'create',
                'payload': self.payload(4, pool=False),
            })
        accepted = self.payload(20)
        preview = self.service.prepare('alice', 'chat', {
            'request_key': 'pool-twenty', 'action': 'create', 'payload': accepted,
        })
        self.assertIn('动态资产池：20 只候选，最多持有 2 只', preview['summary'])
        self.assertIn('每 5 个交易日按 10 日动量排序并等权换股', preview['summary'])

    def test_evolution_uses_one_symbol_limit_and_preserves_asset_pool_gene(self):
        self.assertEqual(len(evolution_03._mutate_symbols([f'{600000+i}' for i in range(20)], 0, 3)), 3)
        self.assertLessEqual(len(evolution_03._mutate_symbols([f'{600000+i}' for i in range(20)], 1, 20)), 2)
        pool = {'top_n': 3, 'rebalance_days': 5, 'ranking_days': 20, 'weighting': 'equal'}
        from huohuo.strategies.legacy import genome
        self.assertEqual(genome.gene_for('momentum', {'n': 10}, ['600001', '600002'], '利好', asset_pool=pool)['scope']['portfolio'], pool)
        symbols = [f'{600000+i:06d}' for i in range(30)]
        actions = []
        evolution_03._emit_crossover(
            actions,
            {'id': 'parent-a', 'kind': 'momentum', 'params': {'n': 10}, 'direction': '利好'},
            {'id': 'parent-b', 'symbols': symbols[:10]},
            'fixed-child',
        )
        self.assertEqual(len(actions[-1]['symbols']), 3)
        evolution_03._emit_crossover(
            actions,
            {'id': 'parent-a', 'kind': 'momentum', 'params': {'n': 10}, 'direction': '利好'},
            {'id': 'parent-c', 'symbols': symbols, 'asset_pool': pool},
            'pool-child',
        )
        self.assertEqual(len(actions[-1]['symbols']), 20)
        self.assertEqual(actions[-1]['asset_pool']['top_n'], 3)

    def test_simulator_never_selects_more_than_top_n(self):
        frames = {code: calc._make_df(items) for code, items in self.history.items()}
        prepared = pools.prepare(frames, 'momentum', {'n': 5}, self.payload(5)['asset_pool'])
        result = pools.simulate(prepared, 100000, force_close=True)
        self.assertTrue(result['rebalances'])
        self.assertTrue(all(len(item['selected']) <= 2 for item in result['rebalances']))
        self.assertGreater(result['equity'], 0)

    def test_shadow_pool_writes_positions_signals_and_app_history(self):
        self.core.notifications.save('alice', {
            'expected_revision': 0, 'enabled': True, 'channels': ['app'],
            'timezone': 'Asia/Shanghai', 'quiet_hours': None, 'external': {},
        })
        payload = self.payload(3)
        payload['asset_pool']['rebalance_days'] = 1
        created = self.command('create', payload)['strategy']
        active = self.command('backtest', {
            'strategy_id': created['id'], 'revision': created['revision'],
            'start_date': '2025-01-01', 'end_date': '2025-10-01',
        })['strategy']
        from huohuo.strategies.storage import Documents
        docs = Documents(self.core.store, 'alice')
        docs.set('shadows', 'meta:' + active['id'], {
            'track_from': '2025-09-01', 'initial_capital': 100000.0,
        })
        result = self.command('shadow', {
            'strategy_id': active['id'], 'revision': active['revision'],
        })
        loop = result['signal_loop']
        self.assertTrue(loop['positions'])
        self.assertTrue(loop['signals'])
        view = self.service.read('alice', active['id'])
        shadow = view['strategy_shadow'][active['id']]
        self.assertTrue(shadow['asset_pool']['selected'])
        self.assertTrue(shadow['asset_pool']['latest_rebalance']['selected'])
        self.core.notifications.tick()
        history = self.core.notifications.in_app('alice')['items']
        self.assertTrue(any(item.get('kind') == 'strategy' for item in history))


if __name__ == '__main__':
    unittest.main()
