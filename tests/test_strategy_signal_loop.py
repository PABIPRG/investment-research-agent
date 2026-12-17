"""策略模拟成交、虚拟持仓和通知的闭环回归。"""
import shutil
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import test_strategy_domain as fixtures
from huohuo.notifications.adaptive import quota_counts
from huohuo.strategies.storage import Documents


class StrategySignalLoopTests(unittest.TestCase):
    setUp = fixtures.StrategyDomainTests.setUp
    tearDown = fixtures.StrategyDomainTests.tearDown
    prepare = fixtures.StrategyDomainTests.prepare
    command = fixtures.StrategyDomainTests.command
    create = fixtures.StrategyDomainTests.create

    def activate(self):
        strategy = self.create()
        strategy = self.command(
            'backtest',
            {
                'strategy_id': strategy['id'],
                'revision': strategy['revision'],
                'start_date': '2025-01-01',
                'end_date': '2025-09-30',
            },
        )['strategy']
        return strategy

    def seed_evolution_strategy(self, navs):
        strategy = self.command(
            'create',
            {
                'name': '自动演进受控策略',
                'kind': 'momentum',
                'params': {'n': 5},
                'securities': [{'code': '600519', 'name': '贵州茅台'}],
                'rationale': '用于受控自动演进测试，不代表投资建议',
                'direction': '利好',
                'auto_apply_evolution': True,
            },
        )['strategy']
        docs = Documents(self.core.store, 'alice')
        with self.core.store.transaction():
            strategy = {
                **strategy,
                'status': 'active',
                'verification_status': 'passed',
                'backtest': {'thresholds_pass': True},
            }
            docs.set('strategies', strategy['id'], strategy)
            docs.set('shadows','meta:'+strategy['id'],{'trajectory_id':'synthetic-signal-evolution'})
            for index, nav in enumerate(navs):
                docs.set(
                    'shadow_equity',
                    f'2025-09-{20 + index:02}',
                    {
                        'overall_nav': nav,
                        'strategies': {
                            strategy['id']: {
                                'trajectory_id':'synthetic-signal-evolution',
                                'engine_version':strategy['engine_version'],
                                'nav': nav,
                                'initial_capital': 100000,
                                'equity': nav * 100000,
                            },
                        },
                    },
                )
        return strategy, docs

    def enable_channels(self, channels=None, external=None):
        self.core.notifications.save(
            'alice',
            {
                'expected_revision': 0,
                'enabled': True,
                'timezone': 'Asia/Shanghai',
                'quiet_hours': None,
                'channels': channels or ['app', 'serverchan'],
                'external': external or {'serverchan': {'sendkey': 'synthetic-key'}},
            },
        )

    @staticmethod
    def snapshot(day, side, quantity, price, after_quantity):
        signal_date = '2025-09-29' if side == 'buy' else '2025-09-30'
        return {
            'name': '合成动量验证',
            'kind': 'momentum',
            'symbols': ['600519'],
            'initial_capital': 100000,
            'equity': 100000,
            'nav': 1,
            'track_from': '2025-09-01',
            'closed_count': 1 if side == 'sell' else 0,
            'per_symbol': {
                '600519': {
                    'qty': after_quantity,
                    'entry_price': price if side == 'buy' else None,
                    'entry_date': day if side == 'buy' else None,
                    'avg_cost': price if side == 'buy' else None,
                    'cash': 100000 - quantity * price if side == 'buy' else quantity * price,
                    'last_close': price,
                    'equity': 100000,
                    'signal_intent': 1 if side == 'buy' else 0,
                    'closed': [],
                    'transactions': [
                        {
                            'symbol': '600519',
                            'side': side,
                            'signal_date': signal_date,
                            'trade_date': day,
                            'price': price,
                            'quantity': quantity,
                            'before_quantity': 0 if side == 'buy' else quantity,
                            'after_quantity': after_quantity,
                            'realized_pnl': None if side == 'buy' else 500.0,
                        }
                    ],
                }
            },
            'symbol_errors': {},
        }

    def test_fill_updates_virtual_position_and_notifies_once(self):
        strategy = self.activate()
        self.enable_channels()
        sent = []

        class Adapter:
            def send(self, permit):
                sent.append((permit['signal_id'], permit['channel'], permit['title']))
                return 'accepted', 'synthetic accepted'

        self.core.notifications.adapters['serverchan'] = Adapter()
        day = '2025-09-30'
        buy = self.snapshot(day, 'buy', 100, 100.0, 100)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=(day, buy, [], [{'source': 'synthetic'}])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            result = self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        self.assertEqual(result['signal_loop']['signals'][0]['side'], 'buy')
        view = self.service.read('alice', strategy['id'])
        self.assertEqual(view['strategy_positions'][0]['quantity'], 100)
        self.assertEqual(view['strategy_positions'][0]['status'], 'holding')
        self.assertEqual(view['strategy_signals'][0]['side'], 'buy')

        self.core.notifications.tick()
        feed = self.core.notifications.in_app('alice')
        strategy_items = [row for row in feed['items'] if row['kind'] == 'strategy']
        self.assertEqual(len(strategy_items), 1)
        self.assertIn('触发买入信号', strategy_items[0]['title'])
        self.assertEqual([row[1] for row in sent], ['serverchan'])
        receipts = self.core.notifications.list('alice')['items']
        statuses = {
            row['channel']: row['status']
            for row in receipts
            if row.get('signal_id') == view['strategy_signals'][0]['id']
        }
        self.assertEqual(statuses, {'app': 'delivered', 'serverchan': 'accepted'})
        self.core.notifications.acknowledge_app('alice', strategy_items[0]['id'])
        self.assertEqual(self.core.notifications.in_app('alice')['items'], [])

        # Replaying the same fill cannot duplicate the signal, position or alert.
        with patch('huohuo.strategies.workflow.shadow_result', return_value=(day, buy, [], [{'source': 'synthetic'}])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            duplicate = self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        self.assertEqual(duplicate['run']['status'], 'skipped')
        self.assertEqual(len(self.service.read('alice', strategy['id'])['strategy_signals']), 1)
        self.assertEqual(len(self.core.notifications.list('alice')['items']), 2)

    def test_sell_closes_virtual_position_and_reports_realized_pnl(self):
        strategy = self.activate()
        self.enable_channels()
        buy = self.snapshot('2025-09-30', 'buy', 100, 100.0, 100)
        sell = self.snapshot('2025-10-08', 'sell', 100, 105.0, 0)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=('2025-09-30', buy, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        self.time = datetime(2025, 10, 8, tzinfo=timezone.utc).timestamp()
        with patch('huohuo.strategies.workflow.shadow_result', return_value=('2025-10-08', sell, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            result = self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        self.assertEqual(result['signal_loop']['signals'][0]['side'], 'sell')
        self.assertEqual(result['signal_loop']['signals'][0]['realized_pnl'], 500.0)
        view = self.service.read('alice', strategy['id'])
        self.assertEqual(view['strategy_positions'][0]['quantity'], 0)
        self.assertEqual(view['strategy_positions'][0]['status'], 'flat')

    def test_signal_policy_is_versioned_and_disables_side_effects(self):
        strategy = self.activate()
        preview = self.prepare(
            'signal_policy',
            {
                'strategy_id': strategy['id'],
                'revision': strategy['revision'],
                'paper_trade': False,
                'signal_notifications': False,
                'evolution_notifications': False,
                'auto_apply_evolution': False,
            },
        )
        self.assertTrue(preview['requires_confirmation'])
        changed = self.service.commit(
            'alice',
            'chat',
            {'preview_id': preview['preview_id'], 'request_key': preview['request_key']},
        )['strategy']
        self.assertEqual(
            changed['execution_policy'],
            {
                'paper_trade': False,
                'signal_notifications': False,
                'evolution_notifications': False,
                'auto_apply_evolution': False,
            },
        )
        self.assertEqual(changed['revision'], strategy['revision'] + 1)
        buy = self.snapshot('2025-09-30', 'buy', 100, 100.0, 100)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=('2025-09-30', buy, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            result = self.command(
                'shadow',
                {'strategy_id': changed['id'], 'revision': changed['revision']},
            )
        self.assertEqual(result['signal_loop'], {'positions': [], 'signals': []})
        self.assertEqual(self.service.read('alice', strategy['id'])['strategy_positions'], [])

    def test_wecom_uses_unified_queue_with_one_controlled_delivery(self):
        strategy = self.activate()
        self.enable_channels(
            ['app', 'wecom'],
            {'wecom': {'key': 'synthetic-wecom-key'}},
        )
        sent = []

        class Adapter:
            def send(self, permit):
                sent.append(permit)
                return 'accepted', 'controlled WeCom accepted'

        self.core.notifications.adapters['wecom'] = Adapter()
        day = '2025-09-30'
        buy = self.snapshot(day, 'buy', 100, 100.0, 100)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=(day, buy, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})

        self.core.notifications.tick()
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]['channel'], 'wecom')
        rows = self.core.store._connect().execute(
            "SELECT channel,status,source_kind,source_id,priority,adaptive_version "
            "FROM notification_queue WHERE principal='alice' "
            "AND source_kind='strategy_signal' ORDER BY channel"
        ).fetchall()
        self.assertEqual([row['channel'] for row in rows], ['app', 'wecom'])
        self.assertEqual([row['status'] for row in rows], ['delivered', 'accepted'])
        self.assertTrue(all(row['source_kind'] == 'strategy_signal' for row in rows))
        self.assertTrue(all(row['source_id'].startswith('SIG_') for row in rows))
        self.assertTrue(all(row['priority'] == 95 for row in rows))
        self.assertTrue(all(row['adaptive_version'] == 'v1:bypass' for row in rows))

    def test_disabling_signal_notifications_cancels_queued_delivery(self):
        strategy = self.activate()
        self.enable_channels(['app'], {})
        day = '2025-09-30'
        buy = self.snapshot(day, 'buy', 100, 100.0, 100)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=(day, buy, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        current = self.service.read('alice', strategy['id'])['strategies'][0]
        disabled = self.command(
            'signal_policy',
            {
                'strategy_id': current['id'],
                'revision': current['revision'],
                'paper_trade': True,
                'signal_notifications': False,
                'evolution_notifications': True,
                'auto_apply_evolution': False,
            },
        )['strategy']
        self.assertFalse(disabled['execution_policy']['signal_notifications'])

        self.core.notifications.tick()
        rows = self.core.store._connect().execute(
            "SELECT status,detail FROM notification_queue "
            "WHERE principal='alice' AND source_kind='strategy_signal'"
        ).fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['status'], 'cancelled')
        self.assertIn('买卖通知已关闭', rows[0]['detail'])
        self.assertFalse(
            any(row['kind'] == 'strategy' for row in self.core.notifications.in_app('alice')['items'])
        )

    def test_evolution_notification_is_pending_only_and_not_auto_applied(self):
        strategy = self.activate()
        self.enable_channels(['app'], {})
        token = 'a' * 32
        preview = {
            'preview_token': token,
            'preview_status': 'pending',
            'actions': [{'type': 'promote'}],
            '_expires_at_epoch': self.time + 1800,
        }
        Documents(self.core.store, 'alice').set('evolution_previews', token, preview)
        queued = self.core.notifications.enqueue_evolution(
            'alice', strategy['id'], strategy['name'], preview
        )
        self.assertEqual(queued['state'], 'queued')
        self.assertEqual(
            Documents(self.core.store, 'alice').get('evolution_previews', token)['preview_status'],
            'pending',
        )

        self.core.notifications.tick()
        row = self.core.store._connect().execute(
            "SELECT source_kind,status,decision_id FROM notification_queue "
            "WHERE principal='alice' AND source_kind='evolution_preview'"
        ).fetchone()
        self.assertEqual((row['source_kind'], row['status'], row['decision_id']), (
            'evolution_preview', 'delivered', 'evolution:' + token,
        ))
        feed = self.core.notifications.in_app('alice')['items']
        self.assertTrue(any(item['kind'] == 'evolution' for item in feed))
        self.assertEqual(
            Documents(self.core.store, 'alice').get('evolution_previews', token)['preview_status'],
            'pending',
        )

    def test_superseded_evolution_preview_cancels_pending_notification(self):
        strategy = self.activate()
        self.enable_channels(['app'], {})
        token = 'b' * 32
        docs = Documents(self.core.store, 'alice')
        preview = {
            'preview_token': token,
            'preview_status': 'pending',
            'actions': [{'type': 'promote'}],
            '_expires_at_epoch': self.time + 1800,
        }
        docs.set('evolution_previews', token, preview)
        self.core.notifications.enqueue_evolution('alice', strategy['id'], strategy['name'], preview)
        docs.update('evolution_previews', token, preview_status='superseded')
        self.core.notifications.tick()
        row = self.core.store._connect().execute(
            "SELECT status,detail FROM notification_queue "
            "WHERE principal='alice' AND decision_id=?",
            ('evolution:' + token,),
        ).fetchone()
        self.assertEqual(row['status'], 'cancelled')
        self.assertIn('状态已变化或失效', row['detail'])

    def test_strategy_and_evolution_rows_do_not_consume_soft_message_quota(self):
        strategy = self.activate()
        self.enable_channels(['app'], {})
        day = '2025-09-30'
        buy = self.snapshot(day, 'buy', 100, 100.0, 100)
        with patch('huohuo.strategies.workflow.shadow_result', return_value=(day, buy, [], [])), \
             patch('huohuo.strategies.workflow.market.load', return_value=({}, [])):
            self.command('shadow', {'strategy_id': strategy['id'], 'revision': strategy['revision']})
        token = 'c' * 32
        preview = {
            'preview_token': token,
            'preview_status': 'pending',
            'actions': [{'type': 'promote'}],
            '_expires_at_epoch': self.time + 1800,
        }
        Documents(self.core.store, 'alice').set('evolution_previews', token, preview)
        self.core.notifications.enqueue_evolution('alice', strategy['id'], strategy['name'], preview)
        self.core.notifications.tick()
        counts = quota_counts(
            self.core.store,
            'alice',
            datetime.fromtimestamp(self.time, timezone.utc),
        )
        self.assertEqual(counts, {'daily': 0, 'weekly': 0})

    def test_unified_migration_preserves_legacy_strategy_delivery(self):
        from huohuo.research_partner.adapters import sqlite_store

        original = sqlite_store._MIGRATIONS_DIR
        with tempfile.TemporaryDirectory() as tmp:
            legacy_dir = Path(tmp) / 'migrations'
            legacy_dir.mkdir()
            for path in original.glob('*.sql'):
                if path.stem <= '025_strategy_signal_loop':
                    shutil.copy2(path, legacy_dir / path.name)
            db_path = Path(tmp) / 'upgrade.sqlite'
            with patch.object(sqlite_store, '_MIGRATIONS_DIR', legacy_dir):
                legacy = sqlite_store.SqliteBusinessStore(db_path)
                db = legacy._connect()
                db.execute(
                    "INSERT INTO strategy_documents VALUES('alice','strategies','STR_test',?)",
                    ('{"name":"迁移策略","execution_policy":{"paper_trade":true,"signal_notifications":true}}',),
                )
                db.execute(
                    "INSERT INTO strategy_signals("
                    "id,principal,strategy_id,strategy_revision,run_id,symbol,name,side,"
                    "signal_date,trade_date,price,quantity,before_quantity,after_quantity,"
                    "realized_pnl,notification_state,evidence,created_at"
                    ") VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        'SIG_' + 'd' * 32, 'alice', 'STR_test', 1, 'RUN_test',
                        '600519', '贵州茅台', 'buy', '2025-09-29', '2025-09-30',
                        100, 100, 0, 100, None, 'pending', '[]', 1,
                    ),
                )
                db.execute(
                    "INSERT INTO strategy_notification_queue("
                    "signal_id,principal,channel,status,eligible_at,expires_at,attempts,"
                    "detail,config_revision,updated_at"
                    ") VALUES(?,?,?,?,?,?,?,?,?,?)",
                    ('SIG_' + 'd' * 32, 'alice', 'wecom', 'unknown', 1, 999, 1,
                     'uncertain', 1, 1),
                )
                db.execute(
                    "INSERT INTO strategy_notification_receipts("
                    "signal_id,principal,channel,permit_id,status,detail,created_at"
                    ") VALUES(?,?,?,?,?,?,?)",
                    ('SIG_' + 'd' * 32, 'alice', 'wecom', 'permit', 'unknown',
                     'uncertain', 1),
                )
                legacy.close()
            upgraded = sqlite_store.SqliteBusinessStore(db_path)
            row = upgraded._connect().execute(
                "SELECT source_kind,source_id,status,attempts FROM notification_queue "
                "WHERE principal='alice'"
            ).fetchone()
            self.assertEqual(
                tuple(row),
                ('strategy_signal', 'SIG_' + 'd' * 32, 'unknown', 1),
            )
            receipt = upgraded._connect().execute(
                "SELECT decision_id,status FROM notification_receipts"
            ).fetchone()
            self.assertEqual(
                tuple(receipt),
                ('signal:SIG_' + 'd' * 32, 'unknown'),
            )
            tables = {
                item[0] for item in upgraded._connect().execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                )
            }
            self.assertNotIn('strategy_notification_queue', tables)
            self.assertNotIn('strategy_notification_receipts', tables)
            upgraded.close()

    def test_new_strategy_defaults_to_auto_apply_evolution(self):
        preview = self.prepare(
            'create',
            {
                'name': '自动演进默认值',
                'kind': 'momentum',
                'params': {'n': 5},
                'securities': [{'code': '600519', 'name': '贵州茅台'}],
                'rationale': '验证新策略默认授权，不代表投资建议',
                'direction': '利好',
            },
        )
        strategy = self.service.commit(
            'alice',
            'chat',
            {'preview_id': preview['preview_id'], 'request_key': preview['request_key']},
        )['strategy']
        self.assertTrue(strategy['execution_policy']['auto_apply_evolution'])
        self.assertIn('自动应用自进化：开启', preview['summary'])

    def test_evolve_auto_applies_promotion_and_notifies_result(self):
        strategy, docs = self.seed_evolution_strategy([1, 1.01, 1.02, 1.03, 1.05])
        sent = []

        class Adapter:
            def send(self, permit):
                sent.append(permit)
                return 'accepted', 'must not be called for evolution'

        self.enable_channels(
            ['app', 'wecom'],
            {'wecom': {'key': 'synthetic-wecom-key'}},
        )
        self.core.notifications.adapters['wecom'] = Adapter()
        result = self.command(
            'evolve',
            {'strategy_id': strategy['id'], 'revision': strategy['revision']},
        )
        self.assertTrue(result['evolution_auto_apply']['applied'])
        self.assertEqual(result['evolution']['preview_status'], 'applied')
        self.assertEqual(docs.get('strategies', strategy['id'])['evolve']['tier'], 2)

        self.core.notifications.tick()
        self.assertEqual(sent, [])
        row = self.core.store._connect().execute(
            "SELECT channel,source_kind,status,title FROM notification_queue "
            "WHERE principal='alice' AND source_id=?",
            (result['evolution']['preview_token'],),
        ).fetchone()
        self.assertEqual(row['channel'], 'app')
        self.assertEqual(row['source_kind'], 'evolution_applied')
        self.assertEqual(row['status'], 'delivered')
        self.assertIn('自进化已自动应用', row['title'])

    def test_warning_continues_the_same_simulation_on_the_next_shadow_update(self):
        source = fixtures.bars

        def with_drop(*args, **kwargs):
            bars = source(*args, **kwargs)
            for row in bars:
                if row['date'] >= '2025-10-04':
                    for field in ('open', 'high', 'low', 'close'):
                        row[field] *= .93
            return bars

        sid = self.activate()['id']
        docs = Documents(self.core.store, 'alice')

        def run(action, **extra):
            revision = docs.get('strategies', sid)['revision']
            return self.command(action, {'strategy_id': sid, 'revision': revision, **extra})

        with patch.object(fixtures, 'bars', with_drop):
            for _ in range(5):
                last = run('shadow')['snapshot']
                self.time += 86400
            self.assertTrue(.90 < last['nav'] <= .95)
            history = docs.all('shadow_equity')
            calls = len(self.calls)
            preview = run('evolve')['evolution']
            self.assertEqual([a['type'] for a in preview['actions']], ['demote'])
            self.assertFalse(self.service.read('alice', sid)['pool']['per_strategy'][0]['risk_warning'])
            run('apply', preview_token=preview['preview_token'])
            self.assertEqual(len(self.calls), calls)
            self.assertEqual(docs.all('shadow_equity'), history)
            following = run('shadow')['snapshot']
        self.assertEqual(following['trajectory_id'], last['trajectory_id'])
        self.assertLess(following['nav'], last['nav'])
        progress = self.service.read('alice', sid)['pool']['per_strategy'][0]
        self.assertEqual(progress['valid_shadow_days'], 6)
        self.assertTrue(progress['risk_warning'])

    def test_warning_keeps_shadow_history_and_tier_two_can_recover_once(self):
        from huohuo.strategies.evolution_records import read_evolution_page
        from huohuo.personalization.legacy.personalize import _active_strategies
        strategy, docs = self.seed_evolution_strategy([1, 1.01, 1.02, 1.03, 1.05])
        self.enable_channels(['app'], {})
        sid = strategy['id']

        def assess():
            current = docs.get('strategies', sid)
            return self.command('evolve', {'strategy_id': sid, 'revision': current['revision']})

        def append_nav(day, nav):
            row = docs.get('shadow_equity', '2025-09-24')
            row['overall_nav'] = nav
            row['strategies'][sid].update(nav=nav, equity=nav * 100000)
            with self.core.store.transaction():
                docs.set('shadow_equity', f'2025-09-{day}', row)

        self.assertTrue(assess()['evolution_auto_apply']['applied'])
        original = docs.get('strategies', sid)
        self.assertEqual(original['evolve']['tier'], 2)
        children = set(docs.all('strategies'))
        append_nav(25, 0.95)
        history = docs.all('shadow_equity')
        meta = docs.get('shadows', 'meta:' + sid)
        warning = assess()
        self.assertEqual([a['type'] for a in warning['evolution']['actions']], ['demote'])
        self.assertEqual(docs.all('shadow_equity'), history)
        self.assertEqual(docs.get('shadows', 'meta:' + sid), meta)
        self.assertEqual(docs.get('strategies', sid)['status'], 'active')
        self.assertNotIn(sid, [rec['id'] for rec in _active_strategies(docs)])
        view = self.service.read('alice', sid)
        self.assertIn(sid, view['automation']['strategy_ids'])
        self.assertEqual(view['pool']['counts']['active'], 1)
        self.assertEqual(sum(view['pool']['counts'].values()), 1)
        self.assertEqual(view['pool']['evolution_counts']['watch'], 1)
        self.assertTrue(view['pool']['per_strategy'][0]['risk_warning'])
        self.assertEqual(assess()['evolution']['actions'], [])
        append_nav(26, 1.01)
        held = assess()['evolution']
        self.assertEqual(held['actions'], [])
        self.assertEqual(held['per_strategy'][0]['behavior'], '风险警示')
        self.assertNotIn('≤', held['per_strategy'][0]['reason'])
        append_nav(27, 1.03)
        recovered = assess()
        self.assertTrue(recovered['evolution_auto_apply']['applied'])
        self.assertEqual([(a['type'], a['from'], a['to']) for a in recovered['evolution']['actions']],
                         [('promote', 'watch', 'active')])
        self.assertEqual(set(docs.all('strategies')), children)
        self.assertEqual(docs.get('strategies', sid)['evolve']['tier'], 2)
        self.assertIn(sid, [rec['id'] for rec in _active_strategies(docs)])
        self.assertEqual(assess()['evolution']['actions'], [])
        final = self.service.read('alice', sid)['pool']['per_strategy'][0]
        self.assertFalse(final['risk_warning'])
        self.assertEqual(final['valid_shadow_days'], 8)
        changes = read_evolution_page(self.service, 'alice', {
            'strategy_id': sid, 'evolution_page': 1, 'changes_only': True,
        })
        self.assertEqual((changes['total'], changes['changed_total']), (6, 3))
        self.assertTrue(all(row['automatic'] for row in changes['events']))
        self.assertEqual([row['actions'][0]['nav'] for row in changes['events']], [1.03, .95, 1.05])
        self.assertNotIn('推荐', str(changes))
        self.assertNotIn('推荐', held['per_strategy'][0]['reason'])
        for result, label in [(warning, '风险警示'), (recovered, '解除风险警示')]:
            notice = self.core.store._connect().execute(
                'SELECT channel,body FROM notification_queue WHERE principal=? AND source_id=?',
                ('alice', result['evolution']['preview_token']),
            ).fetchall()
            self.assertEqual([row['channel'] for row in notice], ['app'])
            self.assertIn(label, notice[0]['body'])

    def test_warning_does_not_block_retirement_or_survive_it(self):
        strategy, docs = self.seed_evolution_strategy([1, 0.98, 0.97, 0.95, 0.90])
        sid = strategy['id']
        with self.core.store.transaction():
            docs.set('strategies', sid, {**strategy, 'evolve': {'state': 'watch', 'tier': 2}})
        result = self.command('evolve', {'strategy_id': sid, 'revision': strategy['revision']})
        self.assertEqual([a['type'] for a in result['evolution']['actions']], ['retire'])
        view = self.service.read('alice', sid)
        self.assertEqual(view['strategies'][0]['status'], 'retired')
        self.assertFalse(view['pool']['per_strategy'][0]['risk_warning'])
        self.assertNotIn(sid, view['automation']['strategy_ids'])

    def test_poor_strategy_auto_retires_and_keeps_result_notice(self):
        strategy, docs = self.seed_evolution_strategy([0.98, 0.95, 0.92, 0.89, 0.85])
        self.enable_channels(
            ['app', 'wecom'],
            {'wecom': {'key': 'synthetic-wecom-key'}},
        )
        sent = []

        class Adapter:
            def send(self, permit):
                sent.append(permit)
                return 'accepted', 'must not be called for retirement'

        self.core.notifications.adapters['wecom'] = Adapter()
        result = self.command(
            'evolve',
            {'strategy_id': strategy['id'], 'revision': strategy['revision']},
        )
        applied = docs.get('strategies', strategy['id'])
        self.assertEqual(applied['status'], 'retired')
        self.assertEqual(applied['evolve']['state'], 'retired')
        self.assertTrue(result['evolution_auto_apply']['applied'])

        self.core.notifications.tick()
        self.assertEqual(sent, [])
        row = self.core.store._connect().execute(
            "SELECT channel,source_kind,status,detail FROM notification_queue "
            "WHERE principal='alice' AND source_id=?",
            (result['evolution']['preview_token'],),
        ).fetchone()
        self.assertEqual(row['channel'], 'app')
        self.assertEqual(
            (row['source_kind'], row['status']),
            ('evolution_applied', 'delivered'),
        )


if __name__ == '__main__':
    unittest.main()
