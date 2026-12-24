# -*- coding: utf-8 -*-
"""Phase 1 数据平面 B1 零网络单测：迁移、Schema 驱动配置、多态扩展槽、
限流熔断、数据网关与 Fail-Closed 交易日历。全部使用假时钟与合成数据，绝不联网。
"""

import json
import tempfile
import unittest
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pandas as pd

from huohuo.contracts import Invalid
from huohuo.data_plane import (
    ADJUSTMENTS,
    ASSET_CLASSES,
    BUILTIN_PROVIDER_SPECS,
    CAPABILITIES,
    PROVIDER_KINDS,
    SUPPORTED_PROVIDER_KINDS,
    TIERS,
    TIER_LABELS,
    UNSUPPORTED_PROVIDER_KIND_CODE,
    CircuitBreaker,
    ConfigFieldSpec,
    ContractMismatchError,
    DataGateway,
    DataPlaneError,
    DataProviderRegistry,
    DataRequest,
    DataResponse,
    FailClosedTradingCalendar,
    ProviderMeta,
    ProviderUnavailableError,
    TokenBucketLimiter,
    UnsupportedProviderKindError,
    is_configured,
    merge_config,
    public_config,
    redact_message,
    secret_field_names,
    validate_provider_kind,
)
from huohuo.market.calendar import CalendarUnavailable, TradingCalendar as VerifiedCalendar
from huohuo.research_entities.errors import SourceUnavailable
from huohuo.research_entities.toolbox.contracts import ToolCall, ToolRequest
from huohuo.research_entities.toolbox.context import ToolUnavailable
from huohuo.research_entities.toolbox.helpers import date_window, staleness_warning
from huohuo.research_entities.toolbox.handlers import equity, market
from huohuo.research_entities.toolbox.trading_calendar import (
    TradingCalendar,
    _build_calendar,
    calendar_for,
)
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore

SECRET = "tok-SECRET-abcdef123456"


def make_store(root: Path) -> SqliteBusinessStore:
    return SqliteBusinessStore(root / "business.sqlite3")


def form_meta() -> ProviderMeta:
    """覆盖全部字段类型的合成配置 schema。"""

    return ProviderMeta(
        provider_id="form_demo",
        display_name="表单演示源",
        tier="L2",
        capabilities=("daily_ohlcv",),
        requires_config=True,
        config_schema=(
            ConfigFieldSpec(key="token", label="Token", field_type="string", required=True, secret=True),
            ConfigFieldSpec(
                key="endpoint", label="网关", field_type="url", default="https://example.invalid"
            ),
            ConfigFieldSpec(key="retries", label="重试", field_type="integer", default=3),
            ConfigFieldSpec(key="strict", label="严格模式", field_type="boolean", default=False),
            ConfigFieldSpec(key="mode", label="模式", field_type="select", options=("fast", "deep"), default="fast"),
            ConfigFieldSpec(key="note", label="备注", field_type="string", max_length=10),
        ),
    )


class OkProvider:
    """按请求口径原样返回的合成数据源。"""

    def __init__(self, meta, *, adjustment=None, volume_verified=False):
        self.meta = meta
        self._adjustment = adjustment
        self._volume_verified = volume_verified

    def fetch(self, request, config):
        adjustment = self._adjustment if self._adjustment is not None else request.adjustment
        return DataResponse(
            provider_id=self.meta.provider_id,
            tier="L1",
            capability=request.capability,
            records=[{"close": 10.0}],
            symbol=request.symbol,
            asset_class=request.asset_class,
            adjustment=adjustment,
            volume_verified=self._volume_verified,
            volume_unit="shares" if self._volume_verified else "unknown",
            volume_unit_evidence="合成核验证据" if self._volume_verified else None,
        )

    def check_health(self, config):
        return {"status": "healthy"}


class FailingProvider:
    """总是抛出含秘密明文的错误，用于脱敏与降级测试。"""

    def __init__(self, meta, secret=SECRET):
        self.meta = meta
        self._secret = secret

    def fetch(self, request, config):
        raise RuntimeError(f"鉴权失败：token {self._secret} 无效")

    def check_health(self, config):
        return {"status": "unhealthy"}


class MigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_migration_file_is_pure_semicolon_ddl(self):
        from huohuo.research_partner.adapters import sqlite_store

        text = (sqlite_store._MIGRATIONS_DIR / "028_data_plane.sql").read_text(encoding="utf-8")
        statements = [item.strip() for item in text.split(";") if item.strip()]
        self.assertEqual(len(statements), 8)
        for statement in statements:
            self.assertIn("CREATE", statement)
            self.assertNotIn("TRIGGER", statement.upper())
            self.assertNotIn("BEGIN", statement.upper())

    def test_four_tables_columns_and_indexes_load_and_reopen_idempotently(self):
        store = make_store(self.root)
        connection = store._connect()
        expected = {
            "data_source_providers": {
                "principal", "provider_id", "provider_kind", "display_name", "tier",
                "enabled", "priority", "endpoint_url", "custom_spec_json", "status",
                "revision", "updated_at",
            },
            "data_source_configs": {"principal", "provider_id", "config", "revision", "updated_at"},
            "data_source_health": {
                "principal", "provider_id", "status", "consecutive_failures",
                "circuit_open_until", "last_error_code", "last_error_message", "last_checked_at",
            },
            "data_source_audit": {"id", "principal", "action", "provider_id", "revision", "body", "created_at"},
            "market_daily_bars": {
                "symbol", "asset_class", "adjustment", "trade_date", "open", "high", "low",
                "close", "volume", "amount", "provider_id", "volume_verified", "volume_unit",
                "volume_unit_evidence", "updated_at",
            },
        }
        for table, columns in expected.items():
            rows = connection.execute(f"PRAGMA table_info({table})").fetchall()
            self.assertEqual({row["name"] for row in rows}, columns, table)
        # 主键与默认值抽查。
        pk = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(data_source_providers)")
            if row["pk"]
        }
        self.assertEqual(pk, {"principal", "provider_id"})
        defaults = {
            row["name"]: row["dflt_value"]
            for row in connection.execute("PRAGMA table_info(data_source_providers)")
        }
        self.assertEqual(defaults["provider_kind"], "'builtin'")
        self.assertEqual(defaults["tier"], "'L1'")
        self.assertEqual(defaults["enabled"], "1")
        self.assertEqual(defaults["priority"], "100")
        self.assertEqual(defaults["custom_spec_json"], "'{}'")
        health_defaults = {
            row["name"]: row["dflt_value"]
            for row in connection.execute("PRAGMA table_info(data_source_health)")
        }
        self.assertEqual(health_defaults["status"], "'unknown'")
        self.assertEqual(health_defaults["circuit_open_until"], "0")
        audit_pk = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(data_source_audit)")
            if row["pk"]
        }
        self.assertEqual(audit_pk, {"id"})
        bars_pk = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(market_daily_bars)")
            if row["pk"]
        }
        self.assertEqual(bars_pk, {"symbol", "asset_class", "adjustment", "trade_date"})
        bars_defaults = {
            row["name"]: row["dflt_value"]
            for row in connection.execute("PRAGMA table_info(market_daily_bars)")
        }
        self.assertEqual(bars_defaults["volume_verified"], "0")
        self.assertEqual(bars_defaults["volume_unit"], "'unknown'")
        indexes = {
            row["name"]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name IN "
                "('data_source_audit','data_source_providers','market_daily_bars')"
            )
        }
        self.assertIn("data_source_audit_owner", indexes)
        self.assertIn("data_source_providers_owner", indexes)
        self.assertIn("market_daily_bars_lookup", indexes)
        self.assertEqual(connection.execute("PRAGMA quick_check").fetchone()[0], "ok")
        store.close()

        # 幂等重开：迁移不重复执行，结构保持不变。
        reopened = make_store(self.root)
        rows = reopened._connect().execute(
            "SELECT count(*) AS n FROM schema_migrations WHERE version='028_data_plane'"
        ).fetchone()
        self.assertEqual(rows["n"], 1)
        tables = {
            row["name"]
            for row in reopened._connect().execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            )
        }
        self.assertTrue(expected.keys() <= tables)
        reopened.close()


class SchemaConfigTests(unittest.TestCase):
    def setUp(self):
        self.meta = form_meta()

    def test_constants_and_meta_serialization(self):
        self.assertEqual(TIERS, ("L0", "L1", "L2", "L3"))
        self.assertEqual(TIER_LABELS["L2"], "用户自带凭证 (BYOK)")
        self.assertEqual(PROVIDER_KINDS, ("builtin", "http_custom", "mcp"))
        self.assertEqual(SUPPORTED_PROVIDER_KINDS, ("builtin", "http_custom"))
        self.assertEqual(UNSUPPORTED_PROVIDER_KIND_CODE, "UNSUPPORTED_PROVIDER_KIND_IN_CURRENT_VERSION")
        self.assertIn("daily_ohlcv", CAPABILITIES)
        self.assertEqual(ADJUSTMENTS, ("none", "qfq", "hfq"))
        self.assertEqual(ASSET_CLASSES, ("a_share", "etf", "index"))
        dumped = self.meta.to_dict()
        self.assertEqual(dumped["tier_label"], "用户自带凭证 (BYOK)")
        self.assertEqual(
            [field["key"] for field in dumped["config_schema"]],
            ["token", "endpoint", "retries", "strict", "mode", "note"],
        )
        self.assertEqual(secret_field_names(self.meta), frozenset({"token"}))

    def test_exception_hierarchy(self):
        error = DataPlaneError("CODE", "消息", {"a": 1})
        self.assertEqual(error.to_dict(), {"code": "CODE", "message": "消息", "details": {"a": 1}})
        unsupported = UnsupportedProviderKindError("mcp")
        self.assertEqual(unsupported.code, UNSUPPORTED_PROVIDER_KIND_CODE)
        self.assertEqual(unsupported.provider_kind, "mcp")
        self.assertEqual(unsupported.details["provider_kind"], "mcp")
        unavailable = ProviderUnavailableError(
            "都不可用", attempted_providers=["a"], failure_reasons={"a": "x"}
        )
        self.assertIsInstance(unavailable, SourceUnavailable)
        self.assertEqual(unavailable.code, "PROVIDER_UNAVAILABLE")
        self.assertTrue(unavailable.retryable)
        self.assertEqual(unavailable.attempted_providers, ["a"])
        mismatch = ContractMismatchError("口径不符", provider_id="p")
        self.assertEqual(mismatch.code, "CONTRACT_MISMATCH")
        self.assertFalse(mismatch.retryable)
        self.assertIsInstance(mismatch, ProviderUnavailableError)

    def test_validate_provider_kind(self):
        self.assertEqual(validate_provider_kind("builtin"), "builtin")
        for kind in ("mcp",):
            with self.assertRaises(UnsupportedProviderKindError) as caught:
                validate_provider_kind(kind)
            self.assertEqual(caught.exception.code, UNSUPPORTED_PROVIDER_KIND_CODE)
        for kind in ("weird", "", None, 3):
            with self.assertRaises(Invalid):
                validate_provider_kind(kind)

    def test_is_configured(self):
        plain = ProviderMeta(provider_id="p", display_name="p", tier="L1")
        self.assertTrue(is_configured(plain, {}))
        self.assertFalse(is_configured(self.meta, {}))
        self.assertFalse(is_configured(self.meta, {"token": "   "}))
        self.assertTrue(is_configured(self.meta, {"token": SECRET}))

    def test_public_config_never_leaks_secret(self):
        config = {"token": SECRET, "endpoint": "https://gw.example.invalid", "retries": 5}
        view = public_config(self.meta, config)
        self.assertNotIn(SECRET, json.dumps(view, ensure_ascii=False))
        self.assertNotIn("token", view)
        self.assertTrue(view["configured"])
        self.assertEqual(view["secret_saved"], {"token": True})
        self.assertEqual(view["endpoint"], "https://gw.example.invalid")
        self.assertEqual(view["retries"], 5)
        # 未保存时暴露默认值而非空值。
        empty_view = public_config(self.meta, {})
        self.assertFalse(empty_view["configured"])
        self.assertEqual(empty_view["secret_saved"], {"token": False})
        self.assertEqual(empty_view["endpoint"], "https://example.invalid")
        self.assertEqual(empty_view["strict"], False)

    def test_merge_config_clear_and_unknown(self):
        old = {"token": SECRET, "endpoint": "https://gw.example.invalid"}
        self.assertEqual(merge_config(self.meta, old, {"clear": True}), {})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"clear": True, "token": "x"})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"clear": False})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"zzz": 1})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, "not-a-dict")

    def test_merge_config_secret_keep_old_on_empty_string(self):
        old = {"token": SECRET}
        merged = merge_config(self.meta, old, {"token": ""})
        self.assertEqual(merged["token"], SECRET)
        merged = merge_config(self.meta, old, {"token": f"  {SECRET}-new  "})
        self.assertEqual(merged["token"], f"{SECRET}-new")

    def test_merge_config_field_type_validation(self):
        old = {"token": SECRET}
        # string：换行与超长拒绝。
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"note": "a\nb"})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"note": "a\rb"})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"note": "x" * 11})
        self.assertEqual(merge_config(self.meta, old, {"note": " ok "})["note"], "ok")
        # url：空串允许；协议与换行校验。
        self.assertEqual(merge_config(self.meta, old, {"endpoint": ""})["endpoint"], "")
        self.assertEqual(
            merge_config(self.meta, old, {"endpoint": "https://x.example.invalid"})["endpoint"],
            "https://x.example.invalid",
        )
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"endpoint": "ftp://x.example.invalid"})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"endpoint": "https://x.example.invalid\r\n"})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"endpoint": 3})
        # integer：bool 与字符串拒绝。
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"retries": True})
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"retries": "5"})
        self.assertEqual(merge_config(self.meta, old, {"retries": 0})["retries"], 0)
        # boolean。
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"strict": "true"})
        self.assertTrue(merge_config(self.meta, old, {"strict": True})["strict"])
        # select。
        with self.assertRaises(Invalid):
            merge_config(self.meta, old, {"mode": "turbo"})
        self.assertEqual(merge_config(self.meta, old, {"mode": "deep"})["mode"], "deep")

    def test_redact_message(self):
        secrets = [SECRET, "abc", "", None, 12]
        self.assertEqual(redact_message(f"失败 {SECRET} 结束", secrets), "失败 *** 结束")
        # 长度不足 4 的秘密不替换（避免误伤普通文本）。
        self.assertEqual(redact_message("abc", ["abc"]), "abc")
        # 长秘密优先替换，避免子串残留。
        self.assertEqual(redact_message("a abcd abcd1234", ["abcd", "abcd1234"]), "a *** ***")
        self.assertEqual(redact_message("", [SECRET]), "")


class RegistryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.store = make_store(self.root)
        self.addCleanup(self.store.close)
        self.registry = DataProviderRegistry(self.store)

    def provider(self, provider_id, kind=OkProvider, **kwargs):
        instance = kind(self.registry.get_meta(provider_id), **kwargs)
        self.registry.register(instance)
        return instance

    def test_builtin_specs_match_delivery(self):
        by_id = {meta.provider_id: meta for meta in BUILTIN_PROVIDER_SPECS}
        self.assertEqual(set(by_id), {"cninfo", "baostock", "sina_tencent", "akshare", "tushare_pro"})
        self.assertEqual(by_id["cninfo"].tier, "L0")
        self.assertEqual(by_id["cninfo"].default_priority, 10)
        self.assertEqual(by_id["cninfo"].capabilities, ("announcements", "company_profile", "issuer_directory"))
        self.assertEqual(by_id["cninfo"].rate_limit_domain, "cninfo")
        self.assertEqual(by_id["baostock"].tier, "L1")
        self.assertEqual(by_id["baostock"].default_priority, 20)
        self.assertEqual(by_id["baostock"].capabilities, ("daily_ohlcv", "index_daily", "intraday_ohlcv"))
        self.assertEqual(by_id["baostock"].rate_limit_domain, "baostock")
        self.assertEqual(
            by_id["sina_tencent"].capabilities, ("quote_snapshot", "daily_ohlcv", "trading_calendar", "market_scan", "news")
        )
        self.assertEqual(by_id["sina_tencent"].default_priority, 30)
        self.assertEqual(by_id["sina_tencent"].rate_limit_domain, "sina_tencent")
        self.assertIn("news", by_id["akshare"].capabilities)
        self.assertIn("intraday_ohlcv", by_id["akshare"].capabilities)
        self.assertIn("sector_membership", by_id["akshare"].capabilities)
        self.assertEqual(by_id["akshare"].default_priority, 40)
        self.assertEqual(by_id["akshare"].rate_limit_domain, "akshare")
        tushare = by_id["tushare_pro"]
        self.assertEqual(tushare.tier, "L2")
        self.assertFalse(tushare.default_enabled)
        self.assertEqual(tushare.default_priority, 15)
        self.assertTrue(tushare.requires_config)
        self.assertTrue(tushare.supports_volume_verified)
        self.assertEqual(tushare.rate_limit_domain, "tushare_pro")
        schema = {spec.key: spec for spec in tushare.config_schema}
        self.assertEqual(schema["token"].field_type, "string")
        self.assertTrue(schema["token"].secret)
        self.assertTrue(schema["token"].required)
        self.assertEqual(schema["endpoint"].field_type, "url")
        self.assertFalse(schema["endpoint"].required)
        self.assertEqual(schema["endpoint"].default, "https://api.tushare.pro")
        # 仅声明已接通的资产类别。具体市场与能力的组合仍受独立授权和路由限制。
        expected_assets = {
            "cninfo": ("a_share", "hk_stock"),
            "baostock": ("a_share", "index"),
            "sina_tencent": ("a_share", "etf", "index", "hk_stock"),
            "akshare": ("a_share", "etf", "index", "hk_stock"),
            "tushare_pro": ("a_share", "etf", "index"),
        }
        expected_adjustments = {
            "cninfo": ("none", "qfq"),
            "baostock": ("none", "qfq"),
            "sina_tencent": ("none",),
            "akshare": ("none", "qfq", "hfq"),
            "tushare_pro": ("none", "qfq", "hfq"),
        }
        for meta in BUILTIN_PROVIDER_SPECS:
            self.assertEqual(meta.asset_classes, expected_assets[meta.provider_id])
            self.assertEqual(meta.adjustments, expected_adjustments[meta.provider_id])
            self.assertEqual(meta.provider_kind, "builtin")
            self.assertTrue(meta.default_enabled or meta.provider_id == "tushare_pro")

    def test_store_file_permission_is_owner_only(self):
        self.assertEqual(self.store.path.stat().st_mode & 0o777, 0o600)

    def test_list_providers_view_shape_and_order(self):
        views = self.registry.list_providers("alice")
        self.assertEqual(
            [view["provider_id"] for view in views],
            ["cninfo", "tushare_pro", "baostock", "sina_tencent", "akshare"],
        )
        view = views[0]
        self.assertEqual(
            set(view),
            {
                "provider_id", "provider_kind", "display_name", "tier", "tier_label",
                "enabled", "priority", "endpoint_url", "capabilities", "asset_classes",
                "adjustments", "supports_volume_verified", "requires_config", "configured",
                "config_schema", "public_config", "health", "revision", "description",
            },
        )
        self.assertEqual(view["tier_label"], "官方原始")
        self.assertTrue(view["enabled"])
        self.assertEqual(view["health"]["status"], "unknown")
        tushare = next(item for item in views if item["provider_id"] == "tushare_pro")
        self.assertFalse(tushare["enabled"])
        self.assertFalse(tushare["configured"])

    def test_save_config_audit_and_runtime_never_leak_secret(self):
        view = self.registry.save_config("alice", "tushare_pro", {"token": SECRET})
        self.assertTrue(view["configured"])
        self.assertEqual(view["public_config"]["secret_saved"], {"token": True})
        self.assertNotIn(SECRET, json.dumps(view, ensure_ascii=False))
        self.assertNotIn(SECRET, json.dumps(self.registry.list_providers("alice"), ensure_ascii=False))
        # 明文只存在于运行时配置与本地库。
        self.assertEqual(self.registry.get_runtime_config("alice", "tushare_pro")["token"], SECRET)
        stored = self.store._connect().execute(
            "SELECT config FROM data_source_configs WHERE principal='alice' AND provider_id='tushare_pro'"
        ).fetchone()["config"]
        self.assertEqual(json.loads(stored)["token"], SECRET)
        # 审计正文只有脱敏视图。
        rows = self.store._connect().execute(
            "SELECT action, body FROM data_source_audit WHERE principal='alice'"
        ).fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["action"], "config_update")
        self.assertNotIn(SECRET, rows[0]["body"])
        self.assertIn("secret_saved", rows[0]["body"])
        # 修订递增。
        self.registry.save_config("alice", "tushare_pro", {"endpoint": "https://gw.example.invalid"})
        rows = self.store._connect().execute(
            "SELECT revision, body FROM data_source_audit WHERE principal='alice' ORDER BY id"
        ).fetchall()
        self.assertEqual([row["revision"] for row in rows], [1, 2])
        self.assertNotIn(SECRET, rows[1]["body"])
        with self.assertRaises(Invalid):
            self.registry.save_config("alice", "no_such_provider", {"token": "x"})
        with self.assertRaises(Invalid):
            self.registry.get_runtime_config("alice", "no_such_provider")

    def test_record_health_redacts_error_message(self):
        self.registry.save_config("alice", "tushare_pro", {"token": SECRET})
        snapshot = self.registry.record_health(
            "alice",
            "tushare_pro",
            status="degraded",
            consecutive_failures=2,
            circuit_open_until=123.5,
            last_error_code="AUTH",
            last_error_message=f"token {SECRET} 被拒绝",
        )
        self.assertEqual(snapshot["status"], "degraded")
        self.assertEqual(snapshot["consecutive_failures"], 2)
        self.assertEqual(snapshot["last_error_code"], "AUTH")
        self.assertNotIn(SECRET, snapshot["last_error_message"])
        self.assertIn("***", snapshot["last_error_message"])
        with self.assertRaises(Invalid):
            self.registry.record_health("alice", "no_such", status="degraded")

    def test_custom_provider_slots_are_reserved_but_rejected(self):
        for kind in ("mcp",):
            with self.assertRaises(UnsupportedProviderKindError) as caught:
                self.registry.register_custom_provider("alice", {"provider_kind": kind})
            self.assertEqual(caught.exception.code, UNSUPPORTED_PROVIDER_KIND_CODE)
            self.assertEqual(caught.exception.provider_kind, kind)
        with self.assertRaises(Invalid):
            self.registry.register_custom_provider("alice", {"provider_kind": "weird"})
        with self.assertRaises(Invalid):
            self.registry.register_custom_provider("alice", {})
        with self.assertRaises(Invalid):
            self.registry.register_custom_provider("alice", "not-a-dict")
        with self.assertRaises(Invalid):
            self.registry.register_custom_provider("alice", {"provider_kind": "builtin"})
        # 内置数据源禁止删除；不存在的记录同样拒绝。
        with self.assertRaises(Invalid):
            self.registry.delete_custom_provider("alice", "baostock")
        with self.assertRaises(Invalid):
            self.registry.delete_custom_provider("alice", "no_such_provider")

    def test_multi_principal_isolation_and_enable_validation(self):
        # 未配置 token 不能启用 tushare_pro。
        with self.assertRaises(Invalid):
            self.registry.update_preferences("bob", [{"provider_id": "tushare_pro", "enabled": True}])
        self.registry.save_config("alice", "tushare_pro", {"token": SECRET})
        # 配置只属于 alice。
        self.assertFalse(
            next(
                view
                for view in self.registry.list_providers("bob")
                if view["provider_id"] == "tushare_pro"
            )["configured"]
        )
        views = self.registry.update_preferences(
            "alice", [{"provider_id": "tushare_pro", "enabled": True, "priority": 15}]
        )
        self.assertEqual([view["provider_id"] for view in views], ["tushare_pro"])
        order = [view["provider_id"] for view in self.registry.list_providers("alice")]
        self.assertLess(order.index("tushare_pro"), order.index("baostock"))
        # bob 未配置：tushare 仍禁用，按默认优先级 15 排序但不可用。
        bob = {view["provider_id"]: view for view in self.registry.list_providers("bob")}
        self.assertFalse(bob["tushare_pro"]["enabled"])
        self.assertEqual(
            [view["provider_id"] for view in self.registry.list_providers("bob")],
            ["cninfo", "tushare_pro", "baostock", "sina_tencent", "akshare"],
        )
        # 审计只记脱敏摘要。
        rows = self.store._connect().execute(
            "SELECT action, body FROM data_source_audit WHERE principal='alice'"
        ).fetchall()
        self.assertTrue(rows)
        for row in rows:
            self.assertNotIn(SECRET, row["body"])

    def test_update_preferences_validation_and_atomicity(self):
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", {"provider_id": "cninfo"})
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "no_such", "enabled": True}])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "cninfo", "enabled": 1}])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "cninfo", "priority": 0}])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "cninfo", "priority": 1001}])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "cninfo", "priority": True}])
        with self.assertRaises(Invalid):
            self.registry.update_preferences("alice", [{"provider_id": "cninfo", "kind": "x"}])
        # 批量中有一项非法 → 整体回滚。
        with self.assertRaises(Invalid):
            self.registry.update_preferences(
                "alice",
                [{"provider_id": "cninfo", "enabled": False}, {"provider_id": "no_such", "enabled": True}],
            )
        self.assertTrue(
            next(
                view
                for view in self.registry.list_providers("alice")
                if view["provider_id"] == "cninfo"
            )["enabled"]
        )
        # 批量更新拒绝重复包含同一 provider_id。
        with self.assertRaises(Invalid):
            self.registry.update_preferences(
                "alice",
                [{"provider_id": "cninfo", "priority": 5}, {"provider_id": "cninfo", "enabled": False}],
            )
        # 边界值与禁用未配置源允许。
        self.registry.update_preferences("alice", [{"provider_id": "tushare_pro", "enabled": False}])
        views = self.registry.update_preferences(
            "alice", [{"provider_id": "baostock", "priority": 1}, {"provider_id": "akshare", "priority": 1000}]
        )
        self.assertEqual([view["provider_id"] for view in views], ["baostock", "akshare"])


class TokenBucketLimiterTests(unittest.TestCase):
    def make(self):
        now = [0.0]
        sleeps = []

        def clock():
            return now[0]

        def sleep(seconds):
            sleeps.append(seconds)
            now[0] += seconds

        return TokenBucketLimiter(clock=clock, sleep=sleep), now, sleeps

    def test_token_consumption_burst_and_refill(self):
        limiter, now, _sleeps = self.make()
        limiter.configure("domain-a", rate_per_sec=1.0, burst=2)
        self.assertTrue(limiter.try_acquire("domain-a"))
        self.assertTrue(limiter.try_acquire("domain-a"))
        self.assertFalse(limiter.try_acquire("domain-a"))
        self.assertAlmostEqual(limiter.remaining("domain-a"), 0.0)
        now[0] += 1.0
        self.assertTrue(limiter.try_acquire("domain-a"))
        self.assertFalse(limiter.try_acquire("domain-a"))
        # 补充不超过突发上限。
        now[0] += 100.0
        self.assertAlmostEqual(limiter.remaining("domain-a"), 2.0)

    def test_domain_isolation_and_unconfigured(self):
        limiter, _now, _sleeps = self.make()
        limiter.configure("domain-a", rate_per_sec=1.0, burst=1)
        self.assertTrue(limiter.try_acquire("domain-b"))
        self.assertTrue(limiter.try_acquire("domain-a"))
        self.assertFalse(limiter.try_acquire("domain-a"))
        self.assertAlmostEqual(limiter.remaining("domain-b"), 0.0)

    def test_acquire_waits_with_injected_sleep(self):
        limiter, now, sleeps = self.make()
        limiter.configure("domain-a", rate_per_sec=1.0, burst=1)
        self.assertTrue(limiter.try_acquire("domain-a"))
        # 超时不足：拒绝且不推进时钟。
        self.assertFalse(limiter.acquire("domain-a", timeout=0.4))
        self.assertAlmostEqual(now[0], 0.0)
        # 超时充足：等待补充后成功。
        self.assertTrue(limiter.acquire("domain-a", timeout=2.0))
        self.assertAlmostEqual(now[0], 1.0)
        self.assertTrue(sleeps)

    def test_configure_rejects_invalid_values(self):
        limiter, _now, _sleeps = self.make()
        with self.assertRaises(ValueError):
            limiter.configure("d", rate_per_sec=0, burst=1)
        with self.assertRaises(ValueError):
            limiter.configure("d", rate_per_sec=1, burst=0)


class CircuitBreakerTests(unittest.TestCase):
    def make(self, threshold=2, cooldown=10.0):
        now = [0.0]
        breaker = CircuitBreaker(clock=lambda: now[0], failure_threshold=threshold, cooldown_seconds=cooldown)
        return breaker, now

    def test_open_after_threshold_and_half_open_recovery(self):
        breaker, now = self.make()
        self.assertTrue(breaker.allow_request("p"))
        breaker.record_failure("p", "E1", "第一次")
        self.assertTrue(breaker.allow_request("p"))
        state = breaker.record_failure("p", "E2", "第二次")
        self.assertEqual(state["status"], "open")
        self.assertEqual(state["consecutive_failures"], 2)
        self.assertFalse(breaker.allow_request("p"))
        # 冷却期内持续拒绝。
        now[0] += 9.9
        self.assertFalse(breaker.allow_request("p"))
        # 冷却结束进入 half_open，只允许单次探测，并发探测在完成前拒绝。
        now[0] += 0.2
        self.assertTrue(breaker.allow_request("p"))
        self.assertEqual(breaker.state("p")["status"], "half_open")
        self.assertFalse(breaker.allow_request("p"))
        # 探测成功 → closed 并清零。
        state = breaker.record_success("p")
        self.assertEqual(state["status"], "closed")
        self.assertEqual(state["consecutive_failures"], 0)
        self.assertTrue(breaker.allow_request("p"))

    def test_half_open_failure_reopens(self):
        breaker, now = self.make(threshold=1, cooldown=5.0)
        breaker.record_failure("p", "E", "m")
        self.assertFalse(breaker.allow_request("p"))
        now[0] += 5.0
        self.assertTrue(breaker.allow_request("p"))
        state = breaker.record_failure("p", "E2", "探测失败")
        self.assertEqual(state["status"], "open")
        self.assertAlmostEqual(state["circuit_open_until"], 10.0)
        self.assertFalse(breaker.allow_request("p"))

    def test_invalid_configuration(self):
        with self.assertRaises(ValueError):
            CircuitBreaker(failure_threshold=0)
        with self.assertRaises(ValueError):
            CircuitBreaker(cooldown_seconds=0)


class DataGatewayTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store = make_store(Path(self.tmp.name))
        self.addCleanup(self.store.close)
        self.registry = DataProviderRegistry(self.store)
        self.now = [0.0]

    def provider(self, provider_id, kind=OkProvider, **kwargs):
        instance = kind(self.registry.get_meta(provider_id), **kwargs)
        self.registry.register(instance)
        return instance

    def health_row(self, provider_id, principal="alice"):
        return self.store._connect().execute(
            "SELECT * FROM data_source_health WHERE principal=? AND provider_id=?",
            (principal, provider_id),
        ).fetchone()

    def enable_tushare(self):
        self.registry.save_config("alice", "tushare_pro", {"token": SECRET})
        self.registry.update_preferences("alice", [{"provider_id": "tushare_pro", "enabled": True}])

    def test_priority_routing_and_fallback(self):
        self.provider("tushare_pro")
        self.provider("baostock")
        self.enable_tushare()
        gateway = DataGateway(self.registry)
        request = DataRequest(capability="daily_ohlcv", symbol="600519", principal="alice")
        candidates = gateway.resolve_candidates(request)
        self.assertEqual([item.meta.provider_id for item in candidates], ["tushare_pro", "baostock"])
        response = gateway.fetch(request)
        self.assertEqual(response.provider_id, "tushare_pro")
        self.assertEqual(self.health_row("tushare_pro")["status"], "healthy")

    def test_failure_falls_back_and_redacts_secret(self):
        self.provider("tushare_pro", FailingProvider)
        self.provider("baostock")
        self.enable_tushare()
        gateway = DataGateway(self.registry)
        request = DataRequest(capability="daily_ohlcv", symbol="600519", principal="alice")
        response = gateway.fetch(request)
        self.assertEqual(response.provider_id, "baostock")
        health = self.health_row("tushare_pro")
        self.assertEqual(health["status"], "degraded")
        self.assertEqual(health["consecutive_failures"], 1)
        self.assertNotIn(SECRET, health["last_error_message"] or "")
        self.assertEqual(health["last_error_message"], "来源暂时不可用")

    def test_all_candidates_fail_raises_with_reasons(self):
        self.provider("tushare_pro", FailingProvider)  # 配置里有 SECRET → 必须脱敏
        self.provider("baostock", FailingProvider, secret="baostock-down")
        self.enable_tushare()
        gateway = DataGateway(self.registry)
        with self.assertRaises(ProviderUnavailableError) as caught:
            gateway.fetch(DataRequest(capability="daily_ohlcv", symbol="600519", principal="alice"))
        error = caught.exception
        self.assertIsInstance(error, SourceUnavailable)
        self.assertEqual(error.code, "PROVIDER_UNAVAILABLE")
        self.assertEqual(error.attempted_providers, ["tushare_pro", "baostock"])
        self.assertEqual(set(error.failure_reasons), {"tushare_pro", "baostock"})
        self.assertNotIn(SECRET, error.failure_reasons["tushare_pro"])
        self.assertEqual(error.failure_reasons["tushare_pro"], "来源暂时不可用")
        self.assertEqual(error.failure_reasons["baostock"], "来源暂时不可用")
        self.assertNotIn("baostock-down", str(error.failure_reasons))
        self.assertNotIn(SECRET, str(error))

    def test_no_candidates_raises_unavailable(self):
        gateway = DataGateway(self.registry)
        with self.assertRaises(ProviderUnavailableError) as caught:
            gateway.fetch(DataRequest(capability="news", principal="alice"))
        self.assertEqual(caught.exception.attempted_providers, [])
        self.assertEqual(caught.exception.failure_reasons, {})

    def test_adjustment_mismatch_is_skipped_not_mixed(self):
        class QfqOnly:
            def __init__(self, meta):
                self.meta = meta

            def fetch(self, request, config):
                return DataResponse(
                    provider_id=self.meta.provider_id,
                    tier="L1",
                    capability="daily_ohlcv",
                    records=[{"close": 1.0}],
                    symbol=request.symbol,
                    adjustment="qfq",
                )

            def check_health(self, config):
                return {}

        self.registry.register(QfqOnly(self.registry.get_meta("baostock")))
        self.provider("sina_tencent")
        gateway = DataGateway(self.registry)
        request = DataRequest(capability="daily_ohlcv", symbol="600519", principal="alice")
        response = gateway.fetch(request)
        # baostock(20) 返回 qfq 与请求 none 不符 → 跳过；sina(30) 同口径 → 使用。
        self.assertEqual(response.provider_id, "sina_tencent")
        self.assertEqual(response.adjustment, "none")
        health = self.health_row("baostock")
        self.assertEqual(health["status"], "degraded")
        self.assertEqual(health["last_error_code"], "CONTRACT_MISMATCH")
        self.assertIn("复权口径", health["last_error_message"])

    def test_volume_verification_required(self):
        self.provider("tushare_pro", volume_verified=True)
        self.enable_tushare()
        gateway = DataGateway(self.registry)
        request = DataRequest(
            capability="daily_ohlcv", symbol="600519", principal="alice",
            requires_volume_verified=True,
        )
        # 只有 tushare_pro 支持量核验。
        self.assertEqual(
            [item.meta.provider_id for item in gateway.resolve_candidates(request)], ["tushare_pro"]
        )
        response = gateway.fetch(request)
        self.assertTrue(response.volume_verified)
        # 未核验响应的源被拒绝，且无同口径候选 → ProviderUnavailableError。
        self.provider("tushare_pro")  # 覆盖为未核验版本
        gateway2 = DataGateway(self.registry, breaker=CircuitBreaker(clock=lambda: self.now[0]))
        with self.assertRaises(ProviderUnavailableError) as caught:
            gateway2.fetch(request)
        self.assertEqual(caught.exception.attempted_providers, ["tushare_pro"])
        self.assertIn("核验", caught.exception.failure_reasons["tushare_pro"])
        self.assertEqual(self.health_row("tushare_pro")["last_error_code"], "CONTRACT_MISMATCH")

    def test_disabled_or_unconfigured_not_candidates(self):
        self.provider("tushare_pro")
        self.provider("baostock")
        gateway = DataGateway(self.registry)
        request = DataRequest(capability="daily_ohlcv", principal="alice")
        # tushare 默认禁用且未配置 → 不参与。
        self.assertNotIn(
            "tushare_pro", [item.meta.provider_id for item in gateway.resolve_candidates(request)]
        )
        # 配置并启用后参与。
        self.enable_tushare()
        self.assertIn(
            "tushare_pro", [item.meta.provider_id for item in gateway.resolve_candidates(request)]
        )
        # 清空配置后，已配置型数据源自动变为 disabled 且未配置，不再参与候选。
        cleared_view = self.registry.save_config("alice", "tushare_pro", {"clear": True})
        self.assertFalse(cleared_view["enabled"])
        self.assertFalse(cleared_view["configured"])
        listed = {
            view["provider_id"]: view for view in self.registry.list_providers("alice")
        }
        self.assertFalse(listed["tushare_pro"]["enabled"])
        self.assertFalse(listed["tushare_pro"]["configured"])
        self.assertNotIn(
            "tushare_pro", [item.meta.provider_id for item in gateway.resolve_candidates(request)]
        )
        # 资产类别与复权口径过滤。
        self.assertEqual(
            [
                item.meta.provider_id
                for item in gateway.resolve_candidates(
                    DataRequest(capability="index_daily", asset_class="index", principal="alice")
                )
            ],
            ["baostock"],
        )
        self.assertEqual(
            gateway.resolve_candidates(
                DataRequest(capability="announcements", asset_class="index", principal="alice")
            ),
            [],
        )
        self.provider("sina_tencent")
        hfq_candidates = [
            item.meta.provider_id
            for item in gateway.resolve_candidates(
                DataRequest(capability="daily_ohlcv", adjustment="hfq", principal="alice")
            )
        ]
        self.assertNotIn("baostock", hfq_candidates)
        self.assertNotIn("sina_tencent", hfq_candidates)

    def test_circuit_open_skips_provider(self):
        self.provider("tushare_pro", FailingProvider)
        self.provider("baostock")
        self.enable_tushare()
        wall_now = [1_700_000_000.0]
        self.registry._clock = lambda: wall_now[0]
        breaker = CircuitBreaker(clock=lambda: self.now[0], failure_threshold=1, cooldown_seconds=60.0)
        gateway = DataGateway(self.registry, breaker=breaker, clock=lambda: self.now[0])
        request = DataRequest(capability="daily_ohlcv", principal="alice")
        response = gateway.fetch(request)
        self.assertEqual(response.provider_id, "baostock")
        self.assertEqual(breaker.state("tushare_pro")["status"], "open")
        health = self.health_row("tushare_pro")
        self.assertEqual(health["status"], "circuit_open")
        # 持久化到 SQLite 的 circuit_open_until 必须换算为墙钟 epoch（而非裸单调时钟 60.0）。
        self.assertAlmostEqual(health["circuit_open_until"], wall_now[0] + 60.0)
        # 第二次请求：tushare 熔断被跳过，baostock 正常返回。
        response = gateway.fetch(request)
        self.assertEqual(response.provider_id, "baostock")
        # 全部失败时，熔断中的源记 circuit_open 且不在尝试列表。
        self.provider("baostock", FailingProvider)
        with self.assertRaises(ProviderUnavailableError) as caught:
            gateway.fetch(request)
        self.assertEqual(caught.exception.attempted_providers, ["baostock"])
        self.assertEqual(caught.exception.failure_reasons["tushare_pro"], "circuit_open")

    def test_rate_limited_skips_provider(self):
        self.provider("tushare_pro", FailingProvider)
        self.provider("baostock")
        self.provider("sina_tencent")
        self.enable_tushare()
        limiter = TokenBucketLimiter(clock=lambda: self.now[0])
        limiter.configure("baostock", rate_per_sec=1.0, burst=1)
        gateway = DataGateway(self.registry, limiter=limiter)
        request = DataRequest(capability="daily_ohlcv", principal="alice")
        # 第一次：tushare 失败，baostock 消耗唯一令牌后成功。
        self.assertEqual(gateway.fetch(request).provider_id, "baostock")
        # 显式要求立即返回时，额度耗尽才直接降级。
        with gateway.execution(queue=False):
            response = gateway.fetch(request)
        self.assertEqual(response.provider_id, "sina_tencent")
        # 限流原因记录在失败摘要中。
        gateway3 = DataGateway(self.registry, limiter=limiter)
        self.provider("sina_tencent", FailingProvider, secret="short-secret")
        with gateway3.execution(queue=False), self.assertRaises(ProviderUnavailableError) as caught:
            gateway3.fetch(request)
        self.assertEqual(caught.exception.failure_reasons.get("baostock"), "rate_limited")

    def test_response_contract_validation(self):
        from huohuo.data_plane.windows import check_response, Rejected
        def contract_problem(response, request, provider):
            try:
                check_response(response, request, provider)
            except Rejected as exc:
                return exc.reason
        request = DataRequest(capability="daily_ohlcv", principal="alice")
        # provider_id 不一致。
        self.assertIsNotNone(
            contract_problem(
                DataResponse(provider_id="other", tier="L1", capability="daily_ohlcv", records=[]),
                request,
                "baostock",
            )
        )
        # 非 DataResponse。
        self.assertIsNotNone(contract_problem({"records": []}, request, "baostock"))
        # 能力不一致。
        self.assertIsNotNone(
            contract_problem(
                DataResponse(provider_id="baostock", tier="L1", capability="news", records=[]),
                request,
                "baostock",
            )
        )
        # 资产类别不一致。
        self.assertIsNotNone(
            contract_problem(
                DataResponse(
                    provider_id="baostock", tier="L1", capability="daily_ohlcv",
                    records=[], asset_class="etf",
                ),
                request,
                "baostock",
            )
        )
        # 全部一致且确有记录。
        self.assertIsNone(
            contract_problem(
                DataResponse(provider_id="baostock", tier="L1", capability="daily_ohlcv", records=[{"close":1}]),
                request,
                "baostock",
            )
        )

    def test_data_response_serialization(self):
        response = DataResponse(
            provider_id="p", tier="L1", capability="daily_ohlcv", records=[{"a": 1}],
            warnings=["w"], raw_meta={"k": "v"},
        )
        dumped = response.to_dict()
        self.assertEqual(dumped["records"], [{"a": 1}])
        self.assertEqual(dumped["warnings"], ["w"])
        self.assertEqual(dumped["raw_meta"], {"k": "v"})
        self.assertEqual(dumped["volume_unit"], "unknown")
        self.assertFalse(dumped["cache_hit"])
        request = DataRequest(capability="quote_snapshot")
        self.assertEqual(request.asset_class, "a_share")
        self.assertEqual(request.adjustment, "none")
        self.assertEqual(request.principal, "local")


class HandlerCalendarContext:
    """零网络工具上下文：注入 _akshare 走离线日历路径；未声明接口一律不可用。"""

    def __init__(self, frames=None, today=None):
        self.frames = dict(frames or {})
        self.calls = []
        self._akshare = object()  # 非 None → _build_calendar 走离线兼容路径
        self._today = today or date(2026, 10, 27)

    def today(self):
        return self._today

    def call_akshare(self, name, **kwargs):
        self.calls.append((name, kwargs))
        if name not in self.frames:
            raise ToolUnavailable(f"测试上下文不提供 {name}")
        value = self.frames[name]
        if isinstance(value, Exception):
            raise value
        return value


def make_call(tool_id, params=None, ctx=None):
    return ToolCall(
        request=ToolRequest(tool_id=tool_id, params=params or {}), entities=[], ctx=ctx or HandlerCalendarContext()
    )


def calendar_frame():
    days = pd.date_range("2026-01-01", "2026-12-31", freq="B")
    return pd.DataFrame({"trade_date": [item.date() for item in days]})


class FailClosedCalendarTests(unittest.TestCase):
    NOW = "2026-10-28T02:00:00+00:00"
    DAYS = [
        "2026-10-01", "2026-10-02", "2026-10-05", "2026-10-06", "2026-10-07",
        "2026-10-08", "2026-10-09", "2026-10-12", "2026-10-13", "2026-10-14",
        "2026-10-15", "2026-10-16", "2026-10-19", "2026-10-20", "2026-10-21",
        "2026-10-22", "2026-10-23", "2026-10-26", "2026-10-27", "2026-10-28",
        "2026-10-29", "2026-10-30",
    ]

    def verified(self, loader=None, now=None):
        document = {
            "source": "sina",
            "source_url": "https://finance.sina.com.cn/realstock/company/klc_td_sh.txt",
            "observed_at": self.NOW,
            "coverage_start": self.DAYS[0],
            "coverage_end": self.DAYS[-1],
            "trading_days": list(self.DAYS),
        }
        return VerifiedCalendar(loader=loader or (lambda: document), now=now or (lambda: self.NOW))

    def test_fail_closed_wrapper(self):
        wrapper = FailClosedTradingCalendar(self.verified())
        # 未刷新一律拒绝。
        for query in (
            lambda: wrapper.is_trading_day(date(2026, 10, 8)),
            lambda: wrapper.latest_on_or_before(date(2026, 10, 8)),
            lambda: wrapper.previous_trading_day(date(2026, 10, 8)),
            lambda: wrapper.recent_trading_days(3, end=date(2026, 10, 8)),
            lambda: wrapper.expected_sessions(date(2026, 10, 1), date(2026, 10, 8)),
        ):
            with self.assertRaises(CalendarUnavailable):
                query()
        wrapper.refresh()
        # 节假日为 False，交易日为 True——绝不按星期猜测。
        self.assertFalse(wrapper.is_trading_day(date(2026, 10, 3)))  # 周六
        self.assertTrue(wrapper.is_trading_day(date(2026, 10, 8)))
        self.assertEqual(wrapper.latest_on_or_before(date(2026, 10, 11)), date(2026, 10, 9))
        self.assertEqual(wrapper.previous_trading_day(date(2026, 10, 8)), date(2026, 10, 7))
        self.assertEqual(
            wrapper.recent_trading_days(3, end=date(2026, 10, 12)),
            [date(2026, 10, 12), date(2026, 10, 9), date(2026, 10, 8)],
        )
        self.assertEqual(wrapper.recent_trading_days(0, end=date(2026, 10, 12)), [])
        self.assertEqual(
            wrapper.expected_sessions(date(2026, 10, 8), date(2026, 10, 12)),
            ["2026-10-08", "2026-10-09", "2026-10-12"],
        )
        # 覆盖范围外、覆盖起点之前、覆盖不足一律拒绝。
        with self.assertRaises(CalendarUnavailable):
            wrapper.is_trading_day(date(2027, 1, 1))
        with self.assertRaises(CalendarUnavailable):
            wrapper.is_trading_day(date(2026, 9, 30))
        with self.assertRaises(CalendarUnavailable):
            wrapper.previous_trading_day(date(2026, 10, 1))
        with self.assertRaises(CalendarUnavailable):
            wrapper.recent_trading_days(30, end=date(2026, 10, 30))
        with self.assertRaises(CalendarUnavailable):
            wrapper.expected_sessions(date(2026, 10, 12), date(2026, 10, 8))

    def test_fail_closed_cache_expired(self):
        def fail():
            raise CalendarUnavailable("来源不可用")

        wrapper = FailClosedTradingCalendar(
            VerifiedCalendar(loader=fail, now=lambda: "2026-11-06T02:00:00+00:00")
        )
        with self.assertRaises(CalendarUnavailable):
            wrapper.refresh()
        with self.assertRaises(CalendarUnavailable):
            wrapper.is_trading_day(date(2026, 10, 8))

    def test_fail_closed_uses_valid_disk_cache_without_refresh(self):
        with tempfile.TemporaryDirectory() as folder:
            cache_path = Path(folder) / "calendar.json"
            cache_path.write_text(
                json.dumps(
                    {
                        "source": "sina",
                        "source_url": "https://finance.sina.com.cn/realstock/company/klc_td_sh.txt",
                        "observed_at": self.NOW,
                        "coverage_start": self.DAYS[0],
                        "coverage_end": self.DAYS[-1],
                        "trading_days": list(self.DAYS),
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            called = []

            def fail_loader():
                called.append(True)
                raise CalendarUnavailable("不应发起网络刷新")

            wrapper = FailClosedTradingCalendar(
                VerifiedCalendar(cache_path=cache_path, loader=fail_loader, now=lambda: self.NOW)
            )
            self.assertTrue(wrapper.is_trading_day(date(2026, 10, 8)))
            self.assertFalse(wrapper.is_trading_day(date(2026, 10, 3)))
            self.assertEqual(called, [])

    def test_toolbox_calendar_fail_closed(self):
        empty = TradingCalendar()
        self.assertEqual(empty.source, "unavailable")
        self.assertTrue(empty.degraded)
        self.assertIsNone(empty.min_date)
        for query in (
            lambda: empty.is_trading_day(date(2026, 10, 8)),
            lambda: empty.latest_on_or_before(date(2026, 10, 8)),
            lambda: empty.previous_trading_day(date(2026, 10, 8)),
            lambda: empty.recent_trading_days(3, end=date(2026, 10, 8)),
        ):
            with self.assertRaises(CalendarUnavailable):
                query()
        # 显式传入 source 但无日期时仍标记 unavailable。
        forced = TradingCalendar(source="sina")
        self.assertEqual(forced.source, "unavailable")
        self.assertTrue(forced.degraded)

        working = TradingCalendar([date.fromisoformat(item) for item in self.DAYS], source="sina")
        self.assertFalse(working.degraded)
        self.assertEqual(working.source, "sina")
        akshare = TradingCalendar([date.fromisoformat(item) for item in self.DAYS], source="akshare")
        self.assertFalse(akshare.degraded)
        self.assertFalse(working.is_trading_day(date(2026, 10, 3)))
        self.assertTrue(working.is_trading_day(date(2026, 10, 8)))
        self.assertEqual(working.latest_on_or_before(date(2026, 10, 11)), date(2026, 10, 9))
        self.assertEqual(working.previous_trading_day(date(2026, 10, 8)), date(2026, 10, 7))
        self.assertEqual(
            working.recent_trading_days(3, end=date(2026, 10, 12)),
            [date(2026, 10, 12), date(2026, 10, 9), date(2026, 10, 8)],
        )
        self.assertEqual(working.recent_trading_days(0), [])
        # 覆盖范围外拒绝，绝不回退工作日近似。
        with self.assertRaises(CalendarUnavailable):
            working.is_trading_day(date(2027, 1, 1))
        with self.assertRaises(CalendarUnavailable):
            working.latest_on_or_before(date(2026, 9, 30))
        with self.assertRaises(CalendarUnavailable):
            working.previous_trading_day(date(2026, 10, 1))
        with self.assertRaises(CalendarUnavailable):
            working.recent_trading_days(30, end=date(2026, 10, 30))

    def test_build_calendar_offline_paths(self):
        # 注入假 akshare 且接口失败 → unavailable，绝不猜测。
        def unavailable_call(name, **kwargs):
            raise ToolUnavailable("离线")

        ctx = SimpleNamespace(_akshare=object(), call_akshare=unavailable_call)
        calendar = _build_calendar(ctx)
        self.assertTrue(calendar.degraded)
        self.assertEqual(calendar.source, "unavailable")
        with self.assertRaises(CalendarUnavailable):
            calendar.is_trading_day(date(2026, 10, 8))
        # 注入假 akshare 且返回日历 → akshare 来源。
        ctx = SimpleNamespace(_akshare=object(), call_akshare=lambda name, **kw: calendar_frame())
        calendar = _build_calendar(ctx)
        self.assertFalse(calendar.degraded)
        self.assertEqual(calendar.source, "akshare")
        self.assertTrue(calendar.is_trading_day(date(2026, 10, 8)))
        # 空日历 → unavailable。
        ctx = SimpleNamespace(_akshare=object(), call_akshare=lambda name, **kw: pd.DataFrame())
        self.assertEqual(_build_calendar(ctx).source, "unavailable")
        # calendar_for 按上下文缓存。
        ctx = HandlerCalendarContext(frames={"tool_trade_date_hist_sina": calendar_frame()})
        first = calendar_for(ctx)
        self.assertIs(first, calendar_for(ctx))
        self.assertFalse(first.degraded)

    def test_helpers_degrade_without_calendar(self):
        # staleness_warning：日历不可用 → 不猜测、不报错。
        ctx = HandlerCalendarContext()
        call = make_call("quote_history", ctx=ctx)
        self.assertIsNone(staleness_warning(call, [{"日期": "2026-01-05"}]))
        # date_window：日历不可用 → 直接使用原始日期。
        call = make_call("quote_history", {"end_date": "2026-10-11", "days": 7}, ctx)
        self.assertEqual(date_window(call, default_days=365), ("20261004", "20261011"))
        # 日历可用时仍对齐最近交易日（周日 → 周五）。
        ctx = HandlerCalendarContext(frames={"tool_trade_date_hist_sina": calendar_frame()})
        call = make_call("quote_history", {"end_date": "2026-10-11", "days": 7}, ctx)
        self.assertEqual(date_window(call, default_days=365), ("20261002", "20261009"))
        # 日历可用时落后提示仍工作。
        call = make_call("quote_history", ctx=ctx)
        warning = staleness_warning(call, [{"日期": "2026-10-20"}])
        self.assertIsNotNone(warning)
        self.assertIn("落后最近交易日", warning)

    def test_limit_pool_lookup_unavailable(self):
        ctx = HandlerCalendarContext()
        result = market.limit_pool_lookup(make_call("limit_pool_lookup", {"pool_type": "涨停"}, ctx))
        self.assertEqual(result.status, "unavailable")
        self.assertEqual(result.source, "market.calendar")
        self.assertIn("交易日历不可用", result.error or "")
        self.assertIn("涨停股池", result.error or "")
        # 日历不可用时不发起任何行情抓取，只尝试过日历本身。
        self.assertEqual([name for name, _kwargs in ctx.calls], ["tool_trade_date_hist_sina"])

    def test_margin_balance_lookup_unavailable(self):
        ctx = HandlerCalendarContext()
        result = equity.margin_balance_lookup(make_call("margin_balance_lookup", {"code": "600519"}, ctx))
        self.assertEqual(result.status, "unavailable")
        self.assertEqual(result.source, "market.calendar")
        self.assertIn("两融明细", result.error or "")
        self.assertEqual([name for name, _kwargs in ctx.calls], ["tool_trade_date_hist_sina"])

    def test_announcement_search_skips_daily_fallback(self):
        ctx = HandlerCalendarContext(frames={"stock_zh_a_disclosure_report_cninfo": []})
        result = equity.announcement_search(
            make_call("announcement_search", {"code": "600519", "days": 30}, ctx)
        )
        # 完整空清单无需交易日历或最近几天的其他来源。
        self.assertEqual(result.status, "empty")
        names = [name for name, _kwargs in ctx.calls]
        self.assertIn("stock_zh_a_disclosure_report_cninfo", names)
        self.assertNotIn("stock_notice_report", names)


if __name__ == "__main__":
    unittest.main()
