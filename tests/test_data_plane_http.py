# -*- coding: utf-8 -*-
"""Phase 1 数据平面 B4：真实 loopback HTTP 验证鉴权、脱敏配置、偏好、
连接探针、自定义槽与缓存清理。代理置为不可达地址，确保零公网。"""

import json
import unittest
from unittest.mock import Mock

import test_strategy_api as fixtures
from huohuo.data_plane import UNSUPPORTED_PROVIDER_KIND_CODE

SECRET = "tok-SECRET-abcdef123456"


class DataSourceHttpApi(unittest.TestCase):
    setUp = fixtures.StrategyApi.setUp
    tearDown = fixtures.StrategyApi.tearDown
    call = fixtures.StrategyApi.call

    def store(self):
        return self.server.mandates.store

    def rows(self, sql, params=()):
        return self.store()._connect().execute(sql, params).fetchall()

    def view(self, provider_id):
        _, data = self.call("/data-plane/providers")
        return next(p for p in data["providers"] if p["provider_id"] == provider_id)

    def test_mutations_invalidate_principal_tool_cache(self):
        tools = Mock()
        self.server.research_tools = tools
        custom = dict(provider_kind="http_custom", provider_id="my_http", display_name="测试接口",
                      endpoint_url="https://8.8.8.8/bars",
                      custom_spec={"capabilities": ["daily_ohlcv"], "field_map": {}})
        for path, body in (
            ("preferences", {"updates": [{"provider_id": "baostock", "enabled": False}]}),
            ("config", {"provider_id": "tushare_pro", "patch": {"token": SECRET}}),
            ("custom-providers", custom),
            ("custom-providers/delete", {"provider_id": "my_http"}),
            ("cache/invalidate", {"symbol": "600519"}),
        ):
            with self.subTest(path=path):
                tools.reset_mock()
                self.assertEqual(self.call("/data-plane/" + path, body)[0], 200)
                tools.invalidate_cache.assert_called_once_with("alice")

    def test_providers_requires_user_auth_and_returns_builtin_catalog(self):
        self.assertEqual(self.call("/data-plane/providers", token="wrong")[0], 403)
        self.assertEqual(self.call("/data-plane/providers", token="test-worker")[0], 403)
        status, data = self.call("/data-plane/providers")
        self.assertEqual(status, 200)
        self.assertEqual(
            {p["provider_id"] for p in data["providers"]},
            {"cninfo", "baostock", "sina_tencent", "akshare", "tushare_pro"},
        )
        self.assertEqual(data["supported_kinds"], ["builtin", "http_custom"])
        self.assertIsNotNone(data["cache_stats"])
        self.assertEqual(data["cache_stats"]["total_bars"], 0)
        tushare = next(p for p in data["providers"] if p["provider_id"] == "tushare_pro")
        self.assertEqual([s["key"] for s in tushare["config_schema"]], ["token", "endpoint"])
        self.assertTrue(tushare["config_schema"][0]["secret"])
        self.assertFalse(tushare["configured"])
        self.assertEqual(tushare["public_config"]["secret_saved"], {"token": False})
        self.assertNotIn(SECRET, json.dumps(data))
        self.assertEqual(self.call("/data-plane/providers", {"x": 1})[0], 404)

    def test_preferences_toggle_priority_and_reject_unknown_fields(self):
        status, data = self.call(
            "/data-plane/preferences", {"updates": [{"provider_id": "baostock", "enabled": False}]}
        )
        self.assertEqual(status, 200)
        baostock = next(p for p in data["providers"] if p["provider_id"] == "baostock")
        self.assertFalse(baostock["enabled"])
        self.assertEqual(
            self.call("/data-plane/preferences", {"updates": [{"provider_id": "baostock", "priority": 5}]})[0],
            200,
        )
        self.assertEqual(self.view("baostock")["priority"], 5)
        self.assertEqual(
            self.call("/data-plane/preferences", {"updates": [], "principal": "bob"})[0], 400
        )
        self.assertEqual(self.call("/data-plane/preferences", {"updates": "no"})[0], 400)
        self.assertEqual(
            self.call("/data-plane/preferences", {"updates": [{"provider_id": "baostock", "token": "x"}]})[0],
            400,
        )
        self.assertEqual(
            self.call("/data-plane/preferences", {"updates": [{"provider_id": "ghost", "enabled": True}]})[0],
            400,
        )
        self.assertEqual(
            self.call("/data-plane/preferences", {"updates": [{"provider_id": "baostock", "priority": 0}]})[0],
            400,
        )
        self.assertEqual(
            self.call(
                "/data-plane/preferences", {"updates": [{"provider_id": "baostock", "priority": 1001}]}
            )[0],
            400,
        )
        # 未完成配置的 BYOK 数据源不能直接启用。
        self.assertEqual(
            self.call(
                "/data-plane/preferences", {"updates": [{"provider_id": "tushare_pro", "enabled": True}]}
            )[0],
            400,
        )

    def test_config_saves_secret_without_plaintext_and_clear_disables(self):
        status, data = self.call(
            "/data-plane/config", {"provider_id": "tushare_pro", "patch": {"token": SECRET}}
        )
        self.assertEqual(status, 200)
        provider = data["provider"]
        self.assertTrue(provider["configured"])
        self.assertEqual(provider["public_config"]["secret_saved"], {"token": True})
        self.assertNotIn("token", provider["public_config"])
        self.assertNotIn(SECRET, json.dumps(data))
        audit = self.rows(
            "SELECT body FROM data_source_audit WHERE action='config_update' "
            "AND provider_id='tushare_pro' ORDER BY id DESC LIMIT 1"
        )
        self.assertEqual(len(audit), 1)
        self.assertNotIn(SECRET, audit[0]["body"])
        self.assertIn("secret_saved", audit[0]["body"])
        # 空字符串保留旧密钥；明文只存在于 0600 业务库。
        self.assertEqual(
            self.call("/data-plane/config", {"provider_id": "tushare_pro", "patch": {"token": ""}})[0],
            200,
        )
        stored = self.rows(
            "SELECT config FROM data_source_configs WHERE provider_id='tushare_pro'"
        )
        self.assertIn(SECRET, stored[0]["config"])
        self.assertTrue(self.view("tushare_pro")["configured"])
        # 启用后清除 → 自动停用。
        self.call("/data-plane/preferences", {"updates": [{"provider_id": "tushare_pro", "enabled": True}]})
        self.server.data_plane_registry.record_health(
            "alice", "tushare_pro", status="unhealthy", consecutive_failures=3,
            circuit_open_until=9999999999.0, last_error_code="FAILED", last_error_message="failed",
        )
        status, data = self.call(
            "/data-plane/config", {"provider_id": "tushare_pro", "patch": {"clear": True}}
        )
        self.assertEqual(status, 200)
        self.assertFalse(data["provider"]["configured"])
        self.assertFalse(data["provider"]["enabled"])
        health = data["provider"]["health"]
        self.assertEqual(health["status"], "unknown")
        self.assertEqual(health["consecutive_failures"], 0)
        self.assertEqual(health["circuit_open_until"], 0.0)
        self.assertIsNone(health["last_error_code"])
        self.assertIsNone(health["last_error_message"])
        stored = self.rows("SELECT config FROM data_source_configs WHERE provider_id='tushare_pro'")
        self.assertEqual(json.loads(stored[0]["config"]), {})
        # 字段与取值校验。
        self.assertEqual(
            self.call("/data-plane/config", {"provider_id": "tushare_pro", "patch": {}, "extra": 1})[0],
            400,
        )
        self.assertEqual(self.call("/data-plane/config", {"provider_id": "", "patch": {}})[0], 400)
        self.assertEqual(
            self.call(
                "/data-plane/config", {"provider_id": "tushare_pro", "patch": {"weird": 1}}
            )[0],
            400,
        )
        self.assertEqual(self.call("/data-plane/config", {"provider_id": "ghost", "patch": {}})[0], 400)

    def test_connection_probe_persists_health_and_redacts_secrets(self):
        # 未配置：零网络、不写健康表。
        status, data = self.call("/data-plane/test-connection", {"provider_id": "tushare_pro"})
        self.assertEqual(status, 200)
        self.assertEqual(data["result"]["status"], "unconfigured")
        self.assertEqual(self.rows("SELECT * FROM data_source_health"), [])
        self.assertEqual(self.call("/data-plane/test-connection", {"provider_id": "ghost"})[0], 400)
        self.assertEqual(
            self.call(
                "/data-plane/test-connection", {"provider_id": "tushare_pro", "session_id": "x"}
            )[0],
            400,
        )
        # 元数据存在但未接入探针实例 → 结构化拒绝。
        registry = self.server.data_plane_registry
        instance = registry._instances.pop("akshare")
        try:
            self.assertEqual(self.call("/data-plane/test-connection", {"provider_id": "akshare"})[0], 400)
        finally:
            registry._instances["akshare"] = instance
        self.call("/data-plane/config", {"provider_id": "tushare_pro", "patch": {"token": SECRET}})
        provider = registry.get_provider("tushare_pro")

        def bad_transport(endpoint, payload, timeout):
            raise RuntimeError(f"boom {SECRET} connection refused")

        provider._transport = bad_transport
        status, data = self.call("/data-plane/test-connection", {"provider_id": "tushare_pro"})
        self.assertEqual(status, 200)
        self.assertEqual(data["result"]["status"], "unhealthy")
        self.assertNotIn(SECRET, json.dumps(data))
        health = data["provider"]["health"]
        self.assertEqual(health["status"], "unhealthy")
        self.assertEqual(health["consecutive_failures"], 1)
        self.assertNotIn(SECRET, health["last_error_message"] or "")
        row = self.rows(
            "SELECT * FROM data_source_health WHERE provider_id='tushare_pro'"
        )[0]
        self.assertEqual(row["status"], "unhealthy")
        self.assertEqual(row["consecutive_failures"], 1)
        self.assertNotIn(SECRET, row["last_error_message"] or "")
        # 连续失败累加。
        self.call("/data-plane/test-connection", {"provider_id": "tushare_pro"})
        row = self.rows(
            "SELECT * FROM data_source_health WHERE provider_id='tushare_pro'"
        )[0]
        self.assertEqual(row["consecutive_failures"], 2)

        # check_health 直接抛出异常时同样返回 200 unhealthy 且完整脱敏。
        def raising_probe(_cfg):
            raise RuntimeError(f"probe crashed with {SECRET}")

        original_probe = provider.check_health
        provider.check_health = raising_probe
        try:
            status, data = self.call("/data-plane/test-connection", {"provider_id": "tushare_pro"})
            self.assertEqual(status, 200)
            self.assertEqual(data["result"]["status"], "unhealthy")
            self.assertEqual(data["result"]["error_code"], "RuntimeError")
            self.assertNotIn(SECRET, json.dumps(data))
            self.assertIn("***", data["result"]["message"])
            crashed_row = self.rows(
                "SELECT * FROM data_source_health WHERE provider_id='tushare_pro'"
            )[0]
            self.assertEqual(crashed_row["consecutive_failures"], 3)
            self.assertNotIn(SECRET, crashed_row["last_error_message"] or "")
        finally:
            provider.check_health = original_probe

        def good_transport(endpoint, payload, timeout):
            self.assertEqual(payload["token"], SECRET)
            return {"code": 0, "data": {}}

        breaker = self.server.data_plane_gateway.breaker
        for _ in range(3):
            breaker.record_failure("tushare_pro", "FAILED", "failed")
        self.assertFalse(breaker.allow_request("tushare_pro"))
        registry.record_health("alice", "tushare_pro", status="unhealthy",
                               consecutive_failures=3, circuit_open_until=9999999999.0)
        provider._transport = good_transport
        status, data = self.call("/data-plane/test-connection", {"provider_id": "tushare_pro"})
        self.assertEqual(status, 200)
        self.assertEqual(data["result"]["status"], "healthy")
        self.assertIsInstance(data["result"]["latency_ms"], (int, float))
        row = self.rows("SELECT * FROM data_source_health WHERE provider_id='tushare_pro'")[0]
        self.assertEqual(row["status"], "healthy")
        self.assertEqual(row["consecutive_failures"], 0)
        self.assertEqual(row["circuit_open_until"], 0.0)
        state = breaker.state("tushare_pro")
        self.assertEqual(state["status"], "closed")
        self.assertEqual(state["consecutive_failures"], 0)
        self.assertEqual(state["circuit_open_until"], 0.0)
        self.assertTrue(breaker.allow_request("tushare_pro"))
        self.assertIsNone(row["last_error_code"])
        self.assertIsNone(row["last_error_message"])

    def test_custom_provider_slot_is_closed_with_structured_code(self):
        self.assertEqual(self.call("/data-plane/custom-providers", token="wrong")[0], 403)
        for kind in ("mcp",):
            status, data = self.call(
                "/data-plane/custom-providers", {"provider_kind": kind, "display_name": "x"}
            )
            self.assertEqual(status, 400)
            self.assertEqual(data["code"], UNSUPPORTED_PROVIDER_KIND_CODE)
            self.assertEqual(data["error"], UNSUPPORTED_PROVIDER_KIND_CODE)
            self.assertEqual(data["details"]["provider_kind"], kind)
        self.assertEqual(self.call("/data-plane/custom-providers", {"provider_kind": "builtin"})[0], 400)
        self.assertEqual(self.call("/data-plane/custom-providers", {"provider_kind": "weird"})[0], 400)
        self.assertEqual(self.call("/data-plane/custom-providers", ["not", "dict"])[0], 400)

    def test_delete_custom_rejects_builtin_and_unknown_ids(self):
        self.assertEqual(
            self.call("/data-plane/custom-providers/delete", {"provider_id": "tushare_pro"})[0], 400
        )
        self.assertEqual(
            self.call("/data-plane/custom-providers/delete", {"provider_id": "ghost"})[0], 400
        )
        self.assertEqual(
            self.call(
                "/data-plane/custom-providers/delete", {"provider_id": "tushare_pro", "extra": 1}
            )[0],
            400,
        )
        # 拒绝删除不影响既有偏好与配置。
        self.call("/data-plane/preferences", {"updates": [{"provider_id": "baostock", "enabled": False}]})
        self.assertFalse(self.view("baostock")["enabled"])

    def test_cache_invalidate_requires_symbol_and_clears_bars(self):
        cache = self.server.data_plane_cache
        self.assertIsNotNone(cache)
        bars = [
            {"date": "2026-10-01", "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0},
            {"date": "2026-10-02", "open": 10.0, "high": 12.0, "low": 9.0, "close": 11.0},
        ]
        cache.upsert_bars("600519", "a_share", "none", bars, provider_id="test")
        cache.upsert_bars("000300", "index", "none", bars[:1], provider_id="test")
        status, data = self.call("/data-plane/cache/invalidate", {"symbol": "600519"})
        self.assertEqual(status, 200)
        self.assertEqual(data["deleted"], 2)
        self.assertEqual(data["cache_stats"]["total_bars"], 1)
        self.assertEqual(data["cache_stats"]["symbols"], 1)
        # 按复权口径收窄。
        cache.upsert_bars("600519", "a_share", "qfq", bars, provider_id="test")
        status, data = self.call(
            "/data-plane/cache/invalidate", {"symbol": "600519", "adjustment": "qfq"}
        )
        self.assertEqual(status, 200)
        self.assertEqual(data["deleted"], 2)
        self.assertEqual(data["cache_stats"]["total_bars"], 1)
        self.assertEqual(self.call("/data-plane/cache/invalidate", {})[0], 400)
        self.assertEqual(self.call("/data-plane/cache/invalidate", {"symbol": ""})[0], 400)
        self.assertEqual(
            self.call("/data-plane/cache/invalidate", {"symbol": "600519", "token": "x"})[0], 400
        )
        self.assertEqual(
            self.call(
                "/data-plane/cache/invalidate", {"symbol": "600519", "asset_class": "weird"}
            )[0],
            400,
        )
        _, data = self.call("/data-plane/providers")
        self.assertEqual(data["cache_stats"]["total_bars"], 1)


if __name__ == "__main__":
    unittest.main()