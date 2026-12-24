"""第二批连接契约。只用临时业务库、合成账户与假时钟。"""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.data_plane import DataProviderRegistry, DataRequest
from huohuo.execution import Conflict
from huohuo.research_partner.adapters.sqlite_store import SqliteBusinessStore


class SourceCase(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.path = Path(root.name) / "business.sqlite3"
        self.now = 1800000000
        self.open_store()

    def open_store(self, providers=()):
        self.store = SqliteBusinessStore(self.path)
        self.addCleanup(self.store.close)
        self.reg = DataProviderRegistry(self.store, providers=providers, clock=lambda: self.now)
        self.catalog = self.reg.connections
        self.db = self.store._connect()

    def command(self, action, key, profile="personal", **kw):
        return self.catalog.command("local", dict(action=action, request_id=key, **kw), profile=profile)

    def change(self, cid, key, profile="personal", **kw):
        rev = self.catalog.get("local", cid, profile).revision
        return self.command("update", key, profile, connection_id=cid, expected_revision=rev, **kw)

    def create(self, key, profile="personal", adapter="tushare_pro", **kw):
        return self.command("add", key, profile, adapter_id=adapter, name=key, enabled=True,
                            **kw)["connection_id"]


class ConnectionTests(SourceCase):
    def test_reserved_or_credential_bearing_custom_endpoints_cannot_shadow_sources(self):
        from test_data_plane_http_custom import spec
        from unittest.mock import patch
        def register(pid, url):
            return self.reg.register_custom_provider("local", dict(
                provider_kind="http_custom", provider_id=pid, display_name="自定义",
                endpoint_url=url, custom_spec=spec()))
        for pid, url in [("sina", "https://8.8.8.8/"), ("conn_legacy", "https://8.8.8.8/"),
                         ("secret", "https://8.8.8.8/bars?token=hidden"),
                         ("alias", "https://data.eastmoney.com/bars")]:
            with self.subTest(pid=pid), self.assertRaises(Invalid):
                register(pid, url)
        with patch("socket.getaddrinfo", side_effect=AssertionError("只登记或浏览不解析域名")):
            register("my_chart", "https://example.invalid/bars")
            self.catalog.view("local")
        self.reg.delete_custom_provider("local", "my_chart")
        with self.assertRaises(Invalid):
            register("my_chart", "https://8.8.8.8/bars")

    def test_personal_studio_organizations_and_credentials_are_separate(self):
        ids = []
        for i, profile in enumerate(["personal", "personal", "studio:lab", "enterprise:a", "enterprise:b"]):
            cid = self.create("client-" + str(i), profile, config={"token": f"synthetic-secret-{i}"})
            ids.append(cid)
            self.assertEqual(self.reg.get_runtime_config("local", cid)["token"], f"synthetic-secret-{i}")
            self.assertNotIn("synthetic-secret", json.dumps(self.catalog.view("local", profile)))
        self.assertEqual(len(set(ids)), 5)
        self.assertEqual(len(self.catalog.view("local", "enterprise:a")["connections"]), 1)
        with self.assertRaises(Invalid):
            self.catalog.get("local", ids[-1], "enterprise:a")
        with self.assertRaises(Invalid):
            self.catalog.get("stranger", ids[0])
        self.change(ids[0], "clear-01", config={"clear": True})
        self.assertFalse(self.catalog.get("local", ids[0]).enabled)
        self.assertTrue(self.catalog.get("local", ids[1]).enabled)
        self.assertEqual(self.reg.get_runtime_config("local", ids[1])["token"], "synthetic-secret-1")
        self.assertNotIn("synthetic-secret", str([tuple(x) for x in self.db.execute(
            "select * from data_source_audit union all select 0,principal,'','',0,receipt,'' from data_source_operations")]))
        self.assertEqual(len(self.reg.list_providers("local")), 5)

    def test_idempotency_stale_revision_unknown_keys_and_rollback(self):
        args = dict(adapter_id="tushare_pro", name="账户", config={"token": "private"})
        result = self.command("add", "new-connection", **args)
        self.assertEqual(result, self.command("add", "new-connection", **args))
        with self.assertRaises(Conflict):
            self.command("add", "new-connection", **{**args, "name": "other"})
        cid = result["connection_id"]
        self.change(cid, "enable-now", enabled=True)
        with self.assertRaises(Conflict):
            self.command("update", "out-of-date", connection_id=cid,
                         expected_revision=result["revision"], enabled=False)
        for item in ({"actor": "admin"}, {"profile_id": "other"}, {"enabled": 1},
                     {"scope": {"rights": {"cloud": True}}}, {"config": {"endpoint": "https://example.org/?token=raw"}}):
            with self.assertRaises(Invalid):
                self.change(cid, "invalid-change", **item)
        with patch.object(self.reg, "_audit", side_effect=RuntimeError("fault")), self.assertRaises(RuntimeError):
            self.change(cid, "rollback", config={"token": "changed"}, enabled=False)
        self.assertEqual(self.reg.get_runtime_config("local", cid)["token"], "private")
        self.assertTrue(self.catalog.get("local", cid).enabled)
        self.assertEqual(self.db.execute("select count(*) from data_source_operations").fetchone()[0], 2)

    def test_upgrade_old_preferences_and_secrets_keeps_baseline_across_reopen(self):
        self.reg.save_config("local", "tushare_pro", {"token": "legacy"})
        self.reg.update_preferences("local", [{"provider_id": "tushare_pro", "enabled": True, "priority": 9}])
        self.db.execute("delete from data_source_connections")
        migration = (Path(__file__).parent.parent / "sidecar/huohuo/research_partner/migrations/031_source_connections.sql").read_text()
        for _ in range(2):
            self.db.executescript(migration)
            self.store.close()
            self.open_store()
            account = self.catalog.get("local", "tushare_pro")
            self.assertEqual((account.priority, account.enabled, account.configured), (9, True, True))
            self.assertEqual(self.reg.get_runtime_config("local", "tushare_pro")["token"], "legacy")
            self.assertEqual(len(self.catalog.view("local")["connections"]), 5)
            self.assertEqual(self.db.execute("select count(*) from data_source_connections").fetchone()[0], 1)
            for action, decision in [("query", "allow"), ("local", "allow"), ("scheduled", "unknown"),
                                     ("model", "unknown"), ("evidence", "unknown"), ("raw_export", "unknown")]:
                self.assertEqual(account.decide(DataRequest("daily_ohlcv", actions=(action,)), "tushare", self.now), decision)

    def test_restoring_an_older_database_requires_review_even_for_default_sources(self):
        import sqlite3
        from contextlib import closing
        from huohuo.data_plane.routing import Route, recheck
        from huohuo.data_plane import ProviderUnavailableError
        cid = self.create("restored-account", config={"token": "original"},
                          scope={"rights": {"backtest": "allow"}}, priority=17)
        old = Route(self.catalog.get("local", "baostock"), "baostock", 0, 0)
        proof = old.provenance(DataRequest("daily_ohlcv"), "prior-execution")
        snapshot = self.path.with_suffix(".backup")
        with closing(sqlite3.connect(snapshot)) as saved:
            self.db.backup(saved)
        self.change(cid, "revoke-account", enabled=False)
        self.change("baostock", "revoke-default", enabled=False)
        self.store.close()
        snapshot.replace(self.path)
        self.open_store()
        self.assertFalse(any(c.enabled for c in self.catalog.accounts("local")))
        self.assertFalse(any(p["enabled"] for p in self.reg.list_providers("local")))
        restored = self.catalog.get("local", cid)
        self.assertTrue(restored.configured)
        self.assertEqual(restored.priority, 17)
        self.assertEqual(restored.rights("CN","daily_ohlcv","tushare")["backtest"], "unknown")
        self.change("baostock", "confirm-restore", enabled=True)
        self.store.close()
        self.open_store()
        self.assertTrue(self.catalog.get("local", "baostock").enabled)
        self.assertFalse(self.catalog.get("local", cid).enabled)
        with self.assertRaises(ProviderUnavailableError):
            recheck(self.reg,"local",proof,("query",))

    def test_failed_write_does_not_suspend_sources_on_reopen(self):
        cid = self.create("keep-open", config={"token": "kept"})
        with patch.object(self.reg, "_audit", side_effect=RuntimeError("fail")), self.assertRaises(RuntimeError):
            self.change(cid, "cancelled-stop", enabled=False)
        self.store.close()
        self.open_store()
        self.assertTrue(self.catalog.get("local", cid).enabled)
        self.assertTrue(self.catalog.get("local", "baostock").enabled)

    def test_specific_denial_expiry_unknown_market_and_invalid_scope_fail_closed(self):
        self.change("akshare", "scope-ak", scope={
            "rights": {"query": "allow", "evidence": "allow", "compute": "allow"}, "max_days": 30,
            "expires_at": self.now + 4, "rules": [
                {"market": "CN", "capability": "daily_ohlcv", "upstream": "sina", "rights": {"compute": "deny"}},
                {"market": "HKEX", "capability": "daily_ohlcv", "rights": {"query": "allow"}},
            ]})
        def decision(upstream="eastmoney", **kw):
            req = DataRequest("daily_ohlcv", **{"actions": ("query", "compute"), **kw})
            return self.catalog.get("local", "akshare").decide(req, upstream, self.now)
        self.assertEqual(decision(start_date="2025-01-01", end_date="2025-01-30"), "allow")
        self.assertEqual(decision(), "range_exceeded")
        self.assertEqual(decision("sina"), "deny")
        self.assertEqual(decision(market="HKEX"), "unsupported")
        self.assertEqual(decision(market="BSE", actions=("query",)), "unsupported")
        self.assertEqual(decision(start_date="2025-01-01", end_date="2025-02-01"), "range_exceeded")
        self.now += 4
        self.assertEqual(decision(), "expired")
        self.db.execute("update data_source_connections set scope_json='[]' where connection_id='akshare'")
        self.assertEqual(decision(), "error")

    def test_block_multiple_sources_once_and_release_individually(self):
        self.command("upstream", "pause", upstream="sina", enabled=False, expected_revision=0)
        self.command("upstream", "resume", upstream="sina", enabled=True, expected_revision=1)
        items = [dict(upstream="sina", expected_revision=2), dict(upstream="tencent", expected_revision=0)]
        before = self.catalog.get("local", "sina_tencent")
        with patch.object(self.catalog, "_recheck", wraps=self.catalog._recheck) as recheck:
            saved = self.command("upstream", "block-two", upstreams=items, enabled=False)
            self.assertEqual(self.command("upstream", "block-two", upstreams=items, enabled=False), saved)
            recheck.assert_called_once_with("local", upstreams={"sina", "tencent"})
        self.assertEqual(saved["count"], 2)
        self.assertEqual(saved["upstreams"], [{"upstream":"sina", "revision":3}, {"upstream":"tencent", "revision":1}])
        audit = [json.loads(row[0]) for row in self.db.execute(
            "SELECT body FROM data_source_audit WHERE json_extract(body, '$.request_id') = 'block-two' ORDER BY id")]
        self.assertEqual([(a["upstream"], a["revision"]) for a in audit], [("sina", 3), ("tencent", 1)])
        self.assertEqual(self.catalog.get("local", "sina_tencent"), before)
        with self.assertRaises(Conflict):
            self.command("upstream", "block-two", upstreams=items[::-1], enabled=False)
        for key in ("sina", "tencent"):
            self.assertTrue(self.catalog.upstream_state("local", "studio:lab", key)[0])
            self.assertTrue(self.catalog.upstream_state("other", "personal", key)[0])
        self.command("upstream", "resume-one", upstream="tencent", enabled=True, expected_revision=1)
        self.assertEqual(self.catalog.upstream_state("local", "personal", "sina"), (False, 3))
        self.assertEqual(self.catalog.upstream_state("local", "personal", "tencent"), (True, 2))

    def test_stale_or_invalid_source_leaves_entire_selection_unchanged(self):
        self.command("upstream", "other-window", upstream="tencent", enabled=False, expected_revision=0)
        one = dict(upstream="sina", expected_revision=0)
        two = dict(upstream="tencent", expected_revision=0)
        with patch.object(self.catalog, "_recheck", wraps=self.catalog._recheck) as recheck:
            with self.assertRaises(Conflict):
                self.command("upstream", "stale", upstreams=[one, two], enabled=False)
            for items in ([], None, [one, one], [one, 42], [one, dict(two, profile="other")],
                          [one, dict(two, upstream=[])], [one, dict(two, upstream="unknown")]):
                with self.subTest(items=items), self.assertRaises(Invalid):
                    self.command("upstream", "invalid", upstreams=items, enabled=False)
            for extra in (dict(enabled=True), dict(enabled=0), dict(enabled=False, **one)):
                with self.assertRaises(Invalid):
                    self.command("upstream", "ambiguous", upstreams=[one, two], **extra)
            recheck.assert_not_called()
        self.assertEqual(self.catalog.upstream_state("local", "personal", "sina"), (True, 0))
        self.assertEqual(self.catalog.upstream_state("local", "personal", "tencent"), (False, 1))
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_operations").fetchone()[0], 1)

    def test_source_batch_rolls_back_if_an_affected_task_fails(self):
        items = [dict(upstream=key, expected_revision=0) for key in ("sina", "tencent")]
        with patch.object(self.catalog, "_recheck", side_effect=RuntimeError("test")):
            with self.assertRaises(RuntimeError):
                self.command("upstream", "batch", upstreams=items, enabled=False)
        for key in ("sina", "tencent"):
            self.assertEqual(self.catalog.upstream_state("local", "personal", key), (True, 0))
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_operations").fetchone()[0], 0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM data_source_audit").fetchone()[0], 0)

    def test_mode_and_upstream_edits_are_scoped_and_versioned(self):
        for action, key, data in [
                ("route", "route-1", dict(market="CN", capability="daily_ohlcv", mode="only", connections=["akshare"])),
                ("upstream", "upstream-1", dict(upstream="sina", enabled=False))]:
            self.command(action, key, expected_revision=0, **data)
            with self.assertRaises(Conflict):
                self.command(action, key + "-stale", expected_revision=0, **data)
        view = self.catalog.view("local")
        self.assertEqual(view["routes"][0]["connections"], ["akshare"])
        self.assertFalse(self.catalog.upstream_state("local", "personal", "sina")[0])
        self.assertTrue(self.catalog.upstream_state("local", "studio:lab", "sina")[0])
        self.assertFalse(self.catalog.view("other")["routes"])
        with self.assertRaises(Invalid):
            self.command("route", "invalid", expected_revision=0, market="CN", capability="news",
                         mode="only", connections=["cninfo"])
