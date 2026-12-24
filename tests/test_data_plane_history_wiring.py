# -*- coding: utf-8 -*-
"""B5a 零网络单测：策略历史行情真正接入 DataGateway + DailyBarCache。

覆盖六个核心场景：
1. 注册表优先级/停用切换后 collect() 实际路由变化；
2. qfq 同日缓存命中与 none 增量缓存（第二次零上游调用）；
3. requires_volume=True 路由到量核验源；无量核验源时 Fail-Closed；
4. ETF 以 asset_class='etf'、adjustment='none' 口径请求；
5. History.index() 走 index_daily 路由，失败转 ToolUnavailable；
6. runtime_services.install 把 gateway 与 principal 注入 server.strategies.history。

全部使用合成数据、假时钟与注入的离线交易日历，绝不联网。
"""

import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pandas as pd

from huohuo.data_plane import (
    DailyBarCache,
    DataGateway,
    DataProviderRegistry,
    DataResponse,
)
from huohuo.research_entities.toolbox.context import ToolUnavailable
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore
from huohuo.server import Service
from huohuo.strategies.history import History, collect, completed_day

SECRET = 'tok-SECRET-abcdef123456'

# 2026-10 的交易日（工作日口径的合成日历）：10-01 周四 … 10-14 周三，与 B2 测试一致。
SESSIONS = [
    '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07',
    '2026-10-08', '2026-10-09', '2026-10-12', '2026-10-13', '2026-10-14',
]

STOCK = {
    'code': '600519',
    'identifiers': {'exchange': 'SSE'},
    'attributes': {'asset_type': 'stock'},
    'instrument_key': 'SSE:600519',
    'entity_id': None,
}
ETF = {
    'code': '510300',
    'identifiers': {'exchange': 'SSE'},
    'attributes': {'asset_type': 'fund'},
    'instrument_key': 'SSE:510300',
    'entity_id': None,
}


def bar(day, *, close=10.5, volume=1000.0):
    return {'date': day, 'open': 10.0, 'high': max(11.0, close), 'low': min(9.5, close),
            'close': close, 'volume': volume, 'amount': 10000.0}


def sessions_between(start, end):
    return [day for day in SESSIONS if start <= day <= end]


class FakeBarsProvider:
    """计数用合成日线 Provider；可注入量核验、失败与 trade_date 口径。"""

    def __init__(self, meta, *, volume_verified=False, fail=False, date_key='date'):
        self.meta = meta
        self.calls = []
        self._volume_verified = volume_verified
        self.fail = fail
        self._date_key = date_key

    def fetch(self, request, config):
        if request.capability == "trading_calendar":
            return DataResponse(self.meta.provider_id,"L1",request.capability,[{"trade_date":d} for d in SESSIONS])
        self.calls.append(request)
        if self.fail:
            raise RuntimeError('上游不可用')
        records = [bar(day) for day in sessions_between(request.start_date, request.end_date)]
        if self._date_key == 'trade_date':
            rows = []
            for record in records:
                item = {key: value for key, value in record.items() if key != 'date'}
                item['trade_date'] = record['date']
                rows.append(item)
            records = rows
        return DataResponse(
            provider_id=self.meta.provider_id, tier='L1', capability=request.capability,
            records=records, symbol=request.symbol, asset_class=request.asset_class,
            adjustment=request.adjustment,
            volume_verified=self._volume_verified,
            volume_unit='shares' if self._volume_verified else 'unknown',
            volume_unit_evidence='合成核验证据' if self._volume_verified else None,
        )

    def check_health(self, config):
        return {'status': 'healthy'}


def offline_calendar_akshare():
    """注入假 akshare：2026 全年工作日交易日历，让 calendar_for 走离线兼容路径。"""
    days = [item.date() for item in pd.date_range('2026-01-01', '2026-12-31', freq='B')]
    return SimpleNamespace(tool_trade_date_hist_sina=lambda: pd.DataFrame({'trade_date': days}))


class HistoryWiringTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = SqliteBusinessStore(Path(self.tmp.name) / 'business.sqlite3')
        self.addCleanup(self.store.close)
        # 假时钟：2026-10-09 23:00 上海（已完成交易日截断为 10-09），可推进。
        self.now = [datetime(2026, 10, 9, 15, 0, tzinfo=timezone.utc).timestamp()]

        def clock():
            return self.now[0]

        self.clock = clock
        self.registry = DataProviderRegistry(self.store)
        from source_fixtures import calendar
        calendar(self.registry,SESSIONS)
        self.cache = DailyBarCache(self.store, clock=clock)
        self.gateway = DataGateway(
            self.registry, clock=clock, bar_cache=self.cache,
            completed_cutoff=lambda: completed_day(clock),
        )
        self.history = History(gateway=self.gateway, principal='alice')
        self.history.ctx._akshare = offline_calendar_akshare()

    def provider(self, provider_id, **kwargs):
        instance = FakeBarsProvider(self.registry.get_meta(provider_id), **kwargs)
        self.registry.register(instance)
        from source_fixtures import grant
        grant(self.registry,provider_id)
        return instance

    def test_provider_priority_switch_changes_routing(self):
        baostock = self.provider('baostock')
        akshare = self.provider('akshare')
        rows, evidence = collect(self.history, STOCK, '2026-10-01', '2026-10-09', self.clock)
        self.assertEqual(evidence['provider'], 'baostock')
        self.assertEqual(evidence['source'], 'data_plane.baostock')
        self.assertFalse(evidence['cache_hit'])
        self.assertEqual(evidence['calendar_status'], 'verified')
        self.assertEqual(evidence['instrument_key'], 'SSE:600519')
        self.assertEqual(evidence['source_symbol'], '600519')
        self.assertEqual(evidence['data_mode'], 'real')
        self.assertEqual(len(rows), 7)
        self.assertEqual([row['date'] for row in rows], SESSIONS[:7])
        self.assertEqual(len(baostock.calls), 1)
        self.assertEqual(len(akshare.calls), 0)
        # 窗口交易日经 params 透传给缓存规划。
        self.assertEqual(baostock.calls[0].params.get('expected_sessions'), SESSIONS[:7])
        # 停用高优源：缓存命中不重查偏好，清缓存以观察真实路由。
        self.registry.update_preferences('alice', [{'provider_id': 'baostock', 'enabled': False}])
        self.cache.invalidate('600519')
        rows, evidence = collect(self.history, STOCK, '2026-10-01', '2026-10-09', self.clock)
        self.assertEqual(evidence['provider'], 'akshare')
        self.assertEqual(len(baostock.calls), 1)
        self.assertEqual(len(akshare.calls), 1)
        # 重新启用并提到更高优先级：路由回到 baostock。
        self.registry.update_preferences(
            'alice', [{'provider_id': 'baostock', 'enabled': True, 'priority': 10}]
        )
        self.cache.invalidate('600519')
        rows, evidence = collect(self.history, STOCK, '2026-10-01', '2026-10-09', self.clock)
        self.assertEqual(evidence['provider'], 'baostock')
        self.assertEqual(len(baostock.calls), 2)
        self.assertEqual(len(akshare.calls), 1)

    def test_qfq_same_day_and_none_reload_whole_window(self):
        baostock = self.provider('baostock')
        sina = self.provider('sina_tencent')
        # 两次独立执行，每次重取全窗。
        rows1, evidence1 = collect(self.history, STOCK, '2026-10-01', '2026-10-09', self.clock)
        self.assertFalse(evidence1['cache_hit'])
        self.assertEqual(baostock.calls[0].adjustment, 'qfq')
        self.assertEqual(len(baostock.calls), 1)
        rows2, evidence2 = collect(self.history, STOCK, '2026-10-01', '2026-10-09', self.clock)
        self.assertFalse(evidence2['cache_hit'])
        self.assertEqual(len(baostock.calls), 2)
        self.assertEqual(rows2, rows1)
        self.assertEqual(self.cache.stats()['total_bars'], 0)
        # ETF 扩展区间仍然重取全部日期。
        rows1, evidence1 = collect(self.history, ETF, '2026-10-01', '2026-10-09', self.clock)
        self.assertFalse(evidence1['cache_hit'])
        self.assertEqual(sina.calls[0].asset_class, 'etf')
        self.assertEqual(sina.calls[0].adjustment, 'none')
        self.now[0] = datetime(2026, 10, 14, 15, 0, tzinfo=timezone.utc).timestamp()  # 上海 10-14 23:00
        rows2, evidence2 = collect(self.history, ETF, '2026-10-01', '2026-10-14', self.clock)
        self.assertFalse(evidence2['cache_hit'])
        self.assertEqual(len(sina.calls), 2)
        self.assertEqual(sina.calls[1].start_date, '2026-10-01')
        self.assertEqual(sina.calls[1].end_date, '2026-10-14')
        self.assertEqual([row['date'] for row in rows2], SESSIONS)
        rows3, evidence3 = collect(self.history, ETF, '2026-10-01', '2026-10-14', self.clock)
        self.assertFalse(evidence3['cache_hit'])
        self.assertEqual(len(sina.calls), 3)
        self.assertEqual(self.cache.stats()['total_bars'], 0)

    def test_requires_volume_routes_to_verified_source_and_fails_closed(self):
        baostock = self.provider('baostock')
        akshare = self.provider('akshare')
        tushare = self.provider('tushare_pro', volume_verified=True)
        self.registry.save_config('alice', 'tushare_pro', {'token': SECRET})
        from source_fixtures import grant
        grant(self.registry,"tushare_pro")
        self.registry.update_preferences('alice', [{'provider_id': 'tushare_pro', 'enabled': True}])
        rows, evidence = collect(
            self.history, STOCK, '2026-10-01', '2026-10-09', self.clock, requires_volume=True
        )
        self.assertEqual(evidence['provider'], 'tushare_pro')
        self.assertTrue(evidence['volume_verified'])
        self.assertEqual(evidence['volume_unit'], 'shares')
        self.assertTrue(evidence['volume_unit_evidence'])
        self.assertEqual(len(rows), 7)
        # 未核验 L1 源在候选阶段即被跳过，一次都不会被调用。
        self.assertEqual(len(baostock.calls), 0)
        self.assertEqual(len(akshare.calls), 0)
        self.assertTrue(tushare.calls[0].requires_volume_verified)
        # Fail-Closed：清空凭证后无量核验源 → ToolUnavailable，绝不静默空列表。
        self.registry.save_config('alice', 'tushare_pro', {'clear': True})
        self.now[0] = datetime(2026, 10, 14, 15, 0, tzinfo=timezone.utc).timestamp()
        with self.assertRaises(ToolUnavailable) as caught:
            collect(
                self.history, STOCK, '2026-10-12', '2026-10-14', self.clock, requires_volume=True
            )
        self.assertIn('没有可用的同口径数据源', str(caught.exception))
        self.assertNotIn(SECRET, str(caught.exception))
        self.assertEqual(len(baostock.calls), 0)
        self.assertEqual(len(akshare.calls), 0)

    def test_etf_uses_etf_asset_class_and_none_adjustment(self):
        sina = self.provider('sina_tencent')
        akshare = self.provider('akshare')
        rows, evidence = collect(self.history, ETF, '2026-10-01', '2026-10-09', self.clock)
        self.assertEqual(evidence['provider'], 'sina_tencent')
        self.assertEqual(evidence['adjustment'], 'none')
        self.assertEqual(evidence['calendar'], 'SSE')
        self.assertEqual(evidence['instrument_key'], 'SSE:510300')
        self.assertEqual(len(sina.calls), 1)
        request = sina.calls[0]
        self.assertEqual(request.capability, 'daily_ohlcv')
        self.assertEqual(request.symbol, '510300')
        self.assertEqual(request.asset_class, 'etf')
        self.assertEqual(request.adjustment, 'none')
        self.assertEqual(len(akshare.calls), 0)
        # 指数身份在数据平面路径同样被拒绝，且不触发任何上游调用。
        index_like = {
            'code': '000300', 'identifiers': {'exchange': 'SSE'},
            'attributes': {'asset_type': 'index'}, 'instrument_key': 'SSE:000300',
        }
        with self.assertRaises(ToolUnavailable):
            self.history(index_like, '2026-10-01', '2026-10-09')
        # 旧字符串入口仅用于 A 股；ETF 代码需要完整证券身份。
        with self.assertRaises(ToolUnavailable):
            self.history('510300', '2026-10-01', '2026-10-09')
        self.assertEqual(len(sina.calls), 1)
        self.assertEqual(len(akshare.calls), 0)

    def test_index_daily_goes_through_gateway_and_keeps_legacy_path(self):
        baostock = self.provider('baostock', date_key='trade_date')
        result = self.history.index('2026-10-01', '2026-10-09')
        self.assertEqual(result['provider'], 'baostock')
        self.assertEqual(result['source'], 'data_plane.baostock')
        self.assertEqual(result['adjustment'], 'none')
        self.assertFalse(result['cache_hit'])
        self.assertEqual(len(baostock.calls), 1)
        request = baostock.calls[0]
        self.assertEqual(request.capability, 'index_daily')
        self.assertEqual(request.symbol, '000300')
        self.assertEqual(request.asset_class, 'index')
        self.assertEqual(request.adjustment, 'none')
        self.assertTrue(result['records'])
        # trade_date 已规范为 date。
        for row in result['records']:
            self.assertIn('date', row)
        self.assertEqual([row['date'] for row in result['records']], SESSIONS[:7])
        # 同窗二次请求仍然访问上游。
        again = self.history.index('2026-10-01', '2026-10-09')
        self.assertFalse(again['cache_hit'])
        self.assertEqual(len(baostock.calls), 2)
        # 上游失败 → ToolUnavailable，绝不静默空列表。
        baostock.fail = True
        with self.assertRaisesRegex(ToolUnavailable,"未收盘"):
            self.history.index('2026-10-12','2026-10-14')
        self.now[0] = datetime(2026,10,14,15,0,tzinfo=timezone.utc).timestamp()
        with self.assertRaises(ToolUnavailable) as caught:
            self.history.index('2026-10-12', '2026-10-14')
        self.assertIn('没有可用的同口径数据源', str(caught.exception))
        # 未注入 gateway：保持 akshare legacy 路径。
        legacy = History()
        captured = {}

        def fake_index(**kwargs):
            captured.update(kwargs)
            return pd.DataFrame({'日期': ['2026-10-01'], '开盘': [10.0], '最高': [11.0],
                                 '最低': [9.5], '收盘': [10.5], '成交量': [1000.0]})

        legacy.ctx._akshare = SimpleNamespace(index_zh_a_hist=fake_index)
        legacy_result = legacy.index('2026-10-01', '2026-10-09')
        self.assertEqual(legacy_result['source'], 'akshare.index_zh_a_hist')
        self.assertEqual(captured['symbol'], '000300')
        self.assertEqual(captured['start_date'], '20261001')
        self.assertEqual(captured['end_date'], '20261009')
        self.assertEqual(len(legacy_result['records']), 1)

    def test_runtime_services_install_wires_gateway_and_principal(self):
        with tempfile.TemporaryDirectory() as tmp:
            server = Service({
                'host': '127.0.0.1', 'port': 0,
                'database': str(Path(tmp) / 'api.sqlite'),
                'principal': 'alice', 'instance_id': 'history-wiring-tests',
                'user_token': 'test-user', 'worker_token': 'test-worker',
            })
            self.addCleanup(server.server_close)
            self.addCleanup(server.mandates.store.close)
            history = server.strategies.history
            self.assertIsInstance(history, History)
            self.assertIs(history.gateway, server.data_plane_gateway)
            self.assertEqual(history.principal, 'alice')
            self.assertIsNotNone(server.data_plane_registry)
            self.assertIsNotNone(server.data_plane_cache)
            self.assertIs(server.data_plane_gateway.bar_cache, server.data_plane_cache)
            self.assertIsNotNone(history.ctx)
            # 接线后端到端可用：注册合成源，经实例网关真实取数一次。
            provider = FakeBarsProvider(server.data_plane_registry.get_meta('baostock'))
            server.data_plane_registry.register(provider)
            from source_fixtures import grant,calendar
            calendar(server.data_plane_registry,SESSIONS)
            grant(server.data_plane_registry,"baostock")
            history.ctx._akshare = offline_calendar_akshare()
            clock = lambda: datetime(2026, 10, 9, 15, 0, tzinfo=timezone.utc).timestamp()
            rows, evidence = collect(history, STOCK, '2026-10-01', '2026-10-09', clock)
            self.assertEqual(evidence['provider'], 'baostock')
            self.assertEqual(evidence['source'], 'data_plane.baostock')
            self.assertEqual(len(rows), 7)
            self.assertEqual(len(provider.calls), 1)


if __name__ == '__main__':
    unittest.main()
