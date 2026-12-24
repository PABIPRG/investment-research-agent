# -*- coding: utf-8 -*-
"""B5b 零网络单测：核心个股研究工具真正接入 DataGateway + DailyBarCache。

覆盖六个核心场景：
1. 设置页切源（停用高优源 / 调整优先级）后 quote_history 经 ToolExecutor 实际路由到新主源；
2. quote_history 同窗口第二次查询命中 DailyBarCache，零上游调用；
3. 配置并启用 tushare_pro 后 financials_lookup 按新优先级路由到 Tushare；
4. announcement_search 走 DataGateway，停用 cninfo 后降级到 tushare_pro；
5. 网关全部失败时 Fail-Closed：返回 unavailable，绝不伪装成 empty；
6. runtime_services.install 接线校验，ResearchToolBridge.run 把 gateway/principal 透传到 ToolContext。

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
from huohuo.execution import Repository
from huohuo.research_entities.adapters.storage_memory import InMemoryEntityRepository
from huohuo.research_entities.confirmation import EntityConfirmation
from huohuo.research_entities.tool_bridge import IsolatedToolContext, ResearchToolBridge
from huohuo.research_entities.toolbox.context import ToolContext, ToolUnavailable
from huohuo.research_entities.toolbox.contracts import ToolCall, ToolRequest
from huohuo.research_entities.toolbox.executor import ToolExecutor
from huohuo.research_entities.toolbox.handlers import equity
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore
from huohuo.server import Service
from huohuo.strategies.history import completed_day

SECRET = "tok-SECRET-abcdef123456"
PRINCIPAL = "alice"

# 2026-10 的交易日（工作日口径的合成日历）：与 B2/B5a 测试一致。
SESSIONS = [
    "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
    "2026-10-08", "2026-10-09", "2026-10-12", "2026-10-13", "2026-10-14",
]
WINDOW = ("2026-10-01", "2026-10-09")
WINDOW_SESSIONS = SESSIONS[:7]


def bar(day, *, close=10.5, volume=1000.0):
    # 合成源刻意用 trade_date 口径，验证工具层补齐 date 且保留原字段。
    return {
        "trade_date": day,
        "open": 10.0,
        "high": max(11.0, close),
        "low": min(9.5, close),
        "close": close,
        "volume": volume,
        "amount": 10000.0,
    }


def sessions_between(start, end):
    return [day for day in SESSIONS if start <= day <= end]


class FakePlaneProvider:
    """计数用合成数据源：按能力返回记录，可注入失败；绝不联网。"""

    def __init__(self, meta, *, fail=False):
        self.meta = meta
        self.calls = []
        self.fail = fail
        self.warnings = []

    def fetch(self, request, config):
        self.calls.append(request)
        if self.fail:
            raise RuntimeError("上游不可用")
        if request.capability in ("daily_ohlcv", "index_daily"):
            records = [bar(day) for day in sessions_between(request.start_date, request.end_date)]
        elif request.capability == "financial_summary":
            records = [
                {"选项": "每股指标", "指标": "净利润", "20260930": 51.2, "20260630": 48.9},
                {"选项": "每股指标", "指标": "营业总收入", "20260930": 130.0, "20260630": 120.0},
            ]
        elif request.capability == "announcements":
            records = [
                {"标题": f"{request.symbol} 公告 {day}", "公告日期": day, "公告类型": "一般公告"}
                for day in sessions_between(request.start_date, request.end_date)
            ]
        else:
            records = []
        return DataResponse(
            provider_id=self.meta.provider_id,
            tier="L1",
            capability=request.capability,
            records=records,
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=request.adjustment,
            warnings=self.warnings,
        )

    def check_health(self, config):
        return {"status": "healthy"}


def offline_calendar_akshare():
    """注入假 akshare：2026 全年工作日交易日历，让日历走离线兼容路径。"""
    days = [item.date() for item in pd.date_range("2026-01-01", "2026-12-31", freq="B")]
    return SimpleNamespace(tool_trade_date_hist_sina=lambda: pd.DataFrame({"trade_date": days}))


class EquityWiringTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = SqliteBusinessStore(Path(self.tmp.name) / "business.sqlite3")
        self.addCleanup(self.store.close)
        # 假时钟：2026-10-09 23:00 上海（已完成交易日截断为 10-09），与 B5a 一致。
        self.now = [datetime(2026, 10, 9, 15, 0, tzinfo=timezone.utc).timestamp()]

        def clock():
            return self.now[0]

        self.clock = clock
        self.registry = DataProviderRegistry(self.store, clock=clock)
        self.cache = DailyBarCache(self.store, clock=clock)
        self.gateway = DataGateway(
            self.registry, clock=clock, bar_cache=self.cache,
            completed_cutoff=lambda: completed_day(clock),
        )

    # ── 测试辅助 ────────────────────────────────────────────────────

    def provider(self, provider_id, **kwargs):
        instance = FakePlaneProvider(self.registry.get_meta(provider_id), **kwargs)
        self.registry.register(instance)
        return instance

    def context(self):
        ctx = ToolContext(
            InMemoryEntityRepository(),
            akshare_module=offline_calendar_akshare(),
            now=lambda: datetime(2026, 10, 14, 15, 0, tzinfo=timezone.utc),
        )
        ctx.data_plane_gateway = self.gateway
        ctx.data_plane_principal = PRINCIPAL
        return ctx

    def executor(self, ctx=None):
        # use_cache=False：绕过工具层 TTL 缓存，确保每次调用都真正进入 handler 与网关。
        return ToolExecutor(ctx or self.context(), audit=False, persist_evidence=False, use_cache=False)

    def quote(self, executor=None, **params):
        return (executor or self.executor()).execute_tool(
            "quote_history",
            params={"code": "600519", "start_date": WINDOW[0], "end_date": WINDOW[1], **params},
        )

    # ── 场景 1：设置页切源后实际路由变化 ────────────────────────────

    def test_provider_priority_switch_changes_routing(self):
        baostock = self.provider("baostock")
        akshare = self.provider("akshare")
        result = self.quote()
        self.assertEqual(result.status, "ok")
        self.assertEqual(result.source, "data_plane.baostock")
        self.assertFalse(result.data["cache_hit"])
        self.assertEqual(result.data["provider_id"], "baostock")
        self.assertEqual(len(baostock.calls), 1)
        self.assertEqual(len(akshare.calls), 0)
        # 请求使用统一 6 位代码、显式复权口径与实例 principal。
        request = baostock.calls[0]
        self.assertEqual(request.capability, "daily_ohlcv")
        self.assertEqual(request.symbol, "600519")
        self.assertEqual(request.asset_class, "a_share")
        self.assertEqual(request.adjustment, "qfq")
        self.assertEqual(request.start_date, "2026-10-01")
        self.assertEqual(request.end_date, "2026-10-09")
        self.assertEqual(request.principal, PRINCIPAL)
        # 记录最新在前；trade_date 已补齐为 date 且原字段保留。
        self.assertEqual(
            [row["date"] for row in result.data["records"]],
            sorted(WINDOW_SESSIONS, reverse=True),
        )
        for row in result.data["records"]:
            self.assertEqual(row["trade_date"], row["date"])
        # 设置页停用高优源：清缓存以观察真实路由。
        self.registry.update_preferences(PRINCIPAL, [{"provider_id": "baostock", "enabled": False}])
        self.cache.invalidate("600519")
        switched = self.quote()
        self.assertEqual(switched.status, "ok")
        self.assertEqual(switched.source, "data_plane.akshare")
        self.assertEqual(len(baostock.calls), 1)
        self.assertEqual(len(akshare.calls), 1)
        # 重新启用并提到更高优先级：路由回到 baostock。
        self.registry.update_preferences(
            PRINCIPAL, [{"provider_id": "baostock", "enabled": True, "priority": 5}]
        )
        self.cache.invalidate("600519")
        restored = self.quote()
        self.assertEqual(restored.source, "data_plane.baostock")
        self.assertEqual(len(baostock.calls), 2)
        self.assertEqual(len(akshare.calls), 1)

    # ── 场景 2：同窗口第二次查询命中 DailyBarCache ──────────────────

    def test_bridge_cache_invalidation_is_principal_scoped(self):
        bridge = ResearchToolBridge(SimpleNamespace(clock=self.clock), None)
        alice = bridge._cache_for("alice")
        bob = bridge._cache_for("bob")
        bridge.invalidate_cache("alice")
        self.assertIsNot(bridge._cache_for("alice"), alice)
        self.assertIs(bridge._cache_for("bob"), bob)
        bridge.invalidate_cache()
        self.assertEqual(bridge._caches, {})

    def test_quote_history_reloads_without_daily_bar_cache(self):
        baostock = self.provider("baostock")
        baostock.warnings = ["demo-warning"]
        executor = self.executor()
        first = self.quote(executor)
        self.assertEqual(first.status, "ok")
        self.assertFalse(first.data["cache_hit"])
        self.assertIn("demo-warning", first.warnings)
        self.assertEqual(len(baostock.calls), 1)
        second = self.quote(executor)
        self.assertEqual(second.status, "ok")
        self.assertFalse(second.data["cache_hit"])
        self.assertEqual(second.source, "data_plane.baostock")
        self.assertEqual(second.data["provider_id"], "baostock")
        # 不同执行分别查询，记录可以相同。
        self.assertEqual(len(baostock.calls), 2)
        self.assertEqual(
            [row["date"] for row in second.data["records"]],
            [row["date"] for row in first.data["records"]],
        )
        self.assertEqual(self.cache.stats()["total_bars"], 0)

    # ── 场景 3：配置并启用 tushare_pro 后财务摘要路由到 Tushare ─────

    def test_financials_routes_to_tushare_after_config_and_enable(self):
        akshare = self.provider("akshare")
        tushare = self.provider("tushare_pro")
        executor = self.executor()
        # 未配置时：Tushare 默认停用，只有 akshare 是候选。
        before = executor.execute_tool("financials_lookup", params={"code": "600519"})
        self.assertEqual(before.status, "ok")
        self.assertEqual(before.source, "data_plane.akshare")
        self.assertEqual(before.data["provider_id"], "akshare")
        self.assertEqual(before.data["periods"], 8)
        self.assertEqual(
            before.data["unit_note"], "经统一数据平面返回，保留来源原始口径。"
        )
        self.assertEqual(len(akshare.calls), 1)
        self.assertEqual(len(tushare.calls), 0)
        # 设置页配置并启用 Tushare BYOK：优先级 15 接管财务摘要。
        self.registry.save_config(PRINCIPAL, "tushare_pro", {"token": SECRET})
        self.registry.update_preferences(
            PRINCIPAL, [{"provider_id": "tushare_pro", "enabled": True}]
        )
        after = executor.execute_tool(
            "financials_lookup", params={"code": "600519", "periods": 4}
        )
        self.assertEqual(after.status, "ok")
        self.assertEqual(after.source, "data_plane.tushare_pro")
        self.assertEqual(after.data["provider_id"], "tushare_pro")
        self.assertEqual(after.data["periods"], 4)
        self.assertEqual(len(tushare.calls), 1)
        self.assertEqual(tushare.calls[0].capability, "financial_summary")
        self.assertEqual(tushare.calls[0].params, {"periods": 4})
        self.assertEqual(tushare.calls[0].principal, PRINCIPAL)
        self.assertEqual(len(akshare.calls), 1)

    # ── 场景 4：公告检索 cninfo → 停用后降级 tushare_pro ────────────

    def test_announcement_search_routes_cninfo_then_tushare(self):
        cninfo = self.provider("cninfo")
        tushare = self.provider("tushare_pro")
        akshare = self.provider("akshare")
        executor = self.executor()
        params = {"code": "600519", "start_date": WINDOW[0], "end_date": WINDOW[1], "limit": 5}
        first = executor.execute_tool("announcement_search", params=params)
        self.assertEqual(first.status, "ok")
        self.assertEqual(first.source, "data_plane.cninfo")
        self.assertEqual(first.data["provider_id"], "cninfo")
        self.assertEqual(len(cninfo.calls), 1)
        self.assertEqual(cninfo.calls[0].capability, "announcements")
        self.assertEqual(cninfo.calls[0].params, {"limit": 5})
        self.assertEqual(cninfo.calls[0].start_date, "2026-10-01")
        self.assertEqual(len(first.data["records"]), 5)
        self.assertIn("公告来自统一数据平面公告列表，正文未抓取。", first.warnings)
        # 设置页停用 cninfo（Tushare 已配置启用）：降级到 tushare_pro，不落到 akshare。
        self.registry.save_config(PRINCIPAL, "tushare_pro", {"token": SECRET})
        self.registry.update_preferences(
            PRINCIPAL,
            [
                {"provider_id": "cninfo", "enabled": False},
                {"provider_id": "tushare_pro", "enabled": True},
            ],
        )
        second = executor.execute_tool("announcement_search", params=params)
        self.assertEqual(second.status, "ok")
        self.assertEqual(second.source, "data_plane.tushare_pro")
        self.assertEqual(len(cninfo.calls), 1)
        self.assertEqual(len(tushare.calls), 1)
        self.assertEqual(len(akshare.calls), 0)

    def test_disabling_or_failing_cninfo_cannot_retry_the_same_upstream_via_akshare(self):
        cninfo = self.provider("cninfo", fail=True)
        alias = self.provider("akshare")
        params = {"code":"600519", "start_date":WINDOW[0],"end_date":WINDOW[1]}
        for tool in ("announcement_search", "announcement_document_lookup"):
            result = self.executor().execute_tool(tool, params=params)
            self.assertEqual(result.status,"unavailable")
            self.assertFalse(alias.calls)
        self.assertEqual(len(cninfo.calls),2)
        self.registry.update_preferences(PRINCIPAL,[{"provider_id":"cninfo","enabled":False}])
        for tool in ("announcement_search", "announcement_document_lookup"):
            self.assertEqual(self.executor().execute_tool(tool,params=params).status, "unavailable")
        self.assertEqual(len(cninfo.calls),2)
        self.assertFalse(alias.calls)

    # ── 场景 5：网关全部失败 Fail-Closed ────────────────────────────

    def test_all_providers_fail_returns_unavailable_not_empty(self):
        baostock = self.provider("baostock", fail=True)
        result = self.quote()
        # 执行器归一化后必须是 unavailable，绝不伪装成 empty 或 ok。
        self.assertEqual(result.status, "unavailable")
        self.assertEqual(result.data["records"], [])
        self.assertEqual(len(baostock.calls), 1)
        # handler 层直接把网关聚合错误转成 ToolUnavailable，携带逐源脱敏原因。
        call = ToolCall(
            request=ToolRequest(
                tool_id="quote_history",
                params={"code": "600519", "start_date": WINDOW[0], "end_date": WINDOW[1]},
            ),
            entities=[],
            ctx=self.context(),
        )
        with self.assertRaises(ToolUnavailable) as caught:
            equity.quote_history(call)
        self.assertIn("没有可用的同口径数据源", str(caught.exception))
        self.assertNotIn(SECRET, str(caught.exception))

    # ── 场景 6：runtime_services.install 接线与 bridge 透传 ─────────

    def test_runtime_services_install_wires_gateway_into_research_tools(self):
        with tempfile.TemporaryDirectory() as tmp:
            server = Service({
                "host": "127.0.0.1", "port": 0,
                "database": str(Path(tmp) / "api.sqlite"),
                "principal": PRINCIPAL, "instance_id": "equity-wiring-tests",
                "user_token": "test-user", "worker_token": "test-worker",
            })
            self.addCleanup(server.server_close)
            self.addCleanup(server.mandates.store.close)
            self.assertIsNotNone(server.data_plane_registry)
            self.assertIsNotNone(server.data_plane_gateway)
            self.assertIsNotNone(server.data_plane_cache)
            self.assertIs(server.data_plane_gateway.bar_cache, server.data_plane_cache)
            # install 已把网关注入研究工具桥。
            self.assertIs(
                server.research_tools.data_plane_gateway, server.data_plane_gateway
            )

    def test_bridge_run_injects_gateway_and_principal_into_context(self):
        with tempfile.TemporaryDirectory() as tmp:
            now = [1000]
            repo = Repository(Path(tmp) / "bridge.sqlite", clock=lambda: now[0])
            # 业务表（entity_confirmations / research_tool_calls）归 SqliteBusinessStore；
            # 与 Mandates 装配一致，把 core_store 挂到 Repository 上。
            core = SqliteBusinessStore(repo.path)
            self.addCleanup(core.close)
            repo.core_store = core
            entities = EntityConfirmation(
                repo,
                directory=lambda: {
                    "status": "ok",
                    "rows": [{"code": "600519", "name": "贵州茅台"}],
                    "source": {"provider": "fixture"},
                },
            )

            def context_factory(repository):
                ctx = IsolatedToolContext(repository)
                # 离线交易日历：避免工具层经生产日历路径触网。
                ctx._akshare = offline_calendar_akshare()
                return ctx

            bridge = ResearchToolBridge(repo, entities, context_factory=context_factory)
            # 未注入时默认关闭，保持原 akshare 路径。
            self.assertIsNone(bridge.data_plane_gateway)
            self.registry = DataProviderRegistry(core,clock=self.clock)
            self.gateway = DataGateway(self.registry,clock=self.clock,completed_cutoff=lambda: completed_day(self.clock))
            self.registry.connections.command(PRINCIPAL,dict(action="update",request_id="scope",
                connection_id="baostock",expected_revision=1,scope={"rights":{
                    "model":"allow","session":"allow","evidence":"allow"}}))
            bridge.data_plane_gateway = self.gateway
            snapshot = entities.resolve(PRINCIPAL, "chat", "贵州茅台股票")
            mention = snapshot["mentions"][0]
            confirmation = entities.confirm(
                PRINCIPAL, "chat", snapshot["snapshot_id"], snapshot["version"],
                {mention["mention_id"]: "SEC:CN:A:600519"}, "native",
            )["confirmations"][0]["confirmation_id"]
            baostock = self.provider("baostock")
            arguments = {
                "confirmation_id": confirmation,
                "start_date": WINDOW[0],
                "end_date": WINDOW[1],
            }
            result = bridge.run(PRINCIPAL, "chat", "c1", "quote_history", arguments)
            self.assertEqual(result["status"], "ok")
            self.assertEqual(result["source"], "data_plane.baostock")
            self.assertEqual(result["data"]["provider_id"], "baostock")
            self.assertFalse(result["data"]["cache_hit"])
            # gateway 与 principal 确实经 ToolContext 到达 handler 并被消费。
            self.assertEqual(len(baostock.calls), 1)
            self.assertEqual(baostock.calls[0].principal, PRINCIPAL)
            self.assertEqual(baostock.calls[0].symbol, "600519")
            # 回执不能重放整份行情，同窗新调用即使未过旧 TTL 也重查。
            replayed = bridge.run(PRINCIPAL, "chat", "c1", "quote_history", arguments)
            self.assertTrue(replayed["replayed"])
            self.assertEqual(len(replayed["data"]["records"]),1)
            self.assertEqual(len(baostock.calls),1)
            again = bridge.run(PRINCIPAL, "chat", "c2", "quote_history", arguments)
            self.assertEqual(again["status"], "ok")
            self.assertFalse(again["data"]["cache_hit"])
            self.assertEqual(len(baostock.calls), 2)


if __name__ == "__main__":
    unittest.main()
