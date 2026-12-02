"""Controlled integration of fixed ETF v2 with the existing A-share pool/signal owner."""
import unittest
from datetime import datetime,timezone
from huohuo.contracts import Invalid
from test_security_background import SecurityFixture

class MainIntegration(SecurityFixture,unittest.TestCase):
    def test_real_costed_etf_updates_research_position_and_signal_once(self):
        payload=self.candidate() | dict(paper_trade=True,signal_notifications=False,evolution_notifications=False,auto_apply_evolution=False)
        s=self.command('create',payload)['strategy']
        s=self.command('backtest',dict(strategy_id=s['id'],revision=s['revision'],start_date='2025-01-01',end_date='2025-09-30',costs=dict(commission_bps=20,slippage_bps=3,sell_tax_bps=1)))['strategy']
        first=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(first['run']['status'],'completed',first['run']['error'])
        self.time=datetime(2025,10,1,9,0,1,tzinfo=timezone.utc).timestamp()
        result=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(result['run']['status'],'completed',result['run']['error'])
        path=result['snapshot']['per_symbol']['SSE:513180']
        self.assertGreater(path['quantity'],0)
        view=self.service.read('alice',s['id'])
        position=view['strategy_positions'][0]
        self.assertEqual(position['symbol'],'513180')
        self.assertAlmostEqual(position['quantity'],path['quantity'],places=7)
        self.assertAlmostEqual(position['equity'],path['equity'][-1],places=7)
        self.assertEqual(len(view['strategy_signals']),1)
        signal=view['strategy_signals'][0]
        self.assertEqual(signal['side'],'buy');self.assertEqual(signal['trade_date'],'2025-10-01')
        self.assertEqual(signal['notification_state'],'disabled')
        again=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
        self.assertEqual(again['run']['status'],'skipped')
        self.assertEqual(len(self.service.read('alice',s['id'])['strategy_signals']),1)
        # Observe actual synthetic sessions until the shared rule exits; no seeded fills or NAV.
        sold=None
        for day in range(2,18):
            self.time=datetime(2025,10,day,9,0,1,tzinfo=timezone.utc).timestamp()
            current=self.command('shadow',dict(strategy_id=s['id'],revision=s['revision']))
            self.assertEqual(current['run']['status'],'completed',current['run']['error'])
            sold=next((x for x in current['signal_loop']['signals'] if x['side']=='sell'),None)
            if sold:
                replay=current['snapshot']['per_symbol']['SSE:513180']
                self.assertAlmostEqual(sold['realized_pnl'],replay['ledger'][-1]['realized_pnl'])
                self.assertEqual(replay['quantity'],0)
                position=self.service.read('alice',s['id'])['strategy_positions'][0]
                self.assertEqual(position['quantity'],0)
                self.assertAlmostEqual(position['equity'],replay['equity'][-1])
                break
        self.assertIsNotNone(sold)
        self.assertEqual(len(self.service.read('alice',s['id'])['strategy_signals']),2)
        self.assertEqual(self.core.store._connect().execute('SELECT count(*) FROM notification_queue').fetchone()[0],0)

    def test_etf_cannot_enter_legacy_dynamic_pool(self):
        payload=self.candidate()
        payload['asset_pool']=dict(top_n=1,rebalance_days=5,ranking_days=10,weighting='equal')
        with self.assertRaisesRegex(Invalid,'动态资产池仅支持沪深A股'):
            self.prepare('create',payload)
