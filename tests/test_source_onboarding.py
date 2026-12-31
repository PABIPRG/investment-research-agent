"""Personal public sources and strategy source recovery. No external calls."""
from huohuo.data_plane import DataRequest, SinaTencentProvider
from huohuo.data_plane.policy import PERSONAL
from test_listed_prices import rule
from test_source_agreements import Agreements
from test_source_connections import SourceCase


class PersonalMarketDefaults(SourceCase):
    def setUp(self):
        super().setUp()
        self.reg.register(SinaTencentProvider())

    def decide(self, market, actions=("query", "local"), adapter="sina_tencent", capability="quote_snapshot"):
        asset = "hk_stock" if market == "HKEX" else "a_share"
        symbol = "00700" if market == "HKEX" else "920185" if market == "BSE" else "600519"
        req = DataRequest(capability, symbol, market=market, asset_class=asset,
                          actions=actions, principal="local")
        upstream = "tencent" if market != "CN" else "sina"
        return self.catalog.get("local", adapter).decide(req, upstream, self.now)

    def test_personal_public_basic_reads_do_not_need_per_market_grants(self):
        for market in ("CN", "BSE", "HKEX"):
            self.assertEqual(self.decide(market), "allow")
            self.assertEqual(self.decide(market, ("query", "local", "compute")), "allow")
        self.assertEqual(self.decide("HKEX", ("backtest",)), "unsupported")
        self.assertEqual(self.decide("BSE", ("model", "session")), "unknown")
        self.assertEqual(self.decide("HKEX", ("retain",)), "unknown")

    def test_fresh_gateway_reads_bse_and_hk_quotes_and_bars_without_writing_permissions(self):
        from unittest.mock import patch
        from huohuo.data_plane import DataGateway
        from test_listed_prices import quote, block, bar
        gateway = DataGateway(self.reg)
        reader = self.enterContext(patch("huohuo.data_plane.providers.listed_prices._read"))
        for market, asset, symbol, stamp in (
            ("HKEX", "hk_stock", "hk00700", "2026/12/22 16:08:01"),
            ("BSE", "a_share", "bj920185", "20261222153000"),
        ):
            with self.subTest(market=market):
                code = symbol[2:]
                reader.return_value = 'v_' + symbol + '="' + "~".join(quote(code, stamp)) + '";'
                result = gateway.fetch(DataRequest("quote_snapshot", code, asset_class=asset, market=market))
                self.assertEqual(result.records[0]["instrument_key"], f"{market}:{code}")
                day = "2026-12-22"
                reader.return_value = block(symbol, [bar(day)])
                daily = gateway.fetch(DataRequest("daily_ohlcv", code, asset_class=asset,
                                                  market=market, start_date=day, end_date=day))
                self.assertEqual([r["date"] for r in daily.records], [day])
                self.assertEqual(daily.provenance["upstream"], "tencent")
                self.assertIsNone(self.catalog._row("local", "sina_tencent"))

    def test_deny_block_paid_and_custom_stay_closed(self):
        self.change("sina_tencent", "deny-hk", scope={
            "rules": [rule("HKEX", "quote_snapshot", query="deny", local="deny")]})
        self.assertEqual(self.decide("HKEX"), "deny")
        self.assertEqual(self.decide("BSE"), "allow")
        self.command("upstream", "block-tencent", upstream="tencent", enabled=False, expected_revision=0)
        from huohuo.data_plane.routing import plan
        routes, reasons = plan(self.reg, DataRequest("quote_snapshot", "920185", market="BSE",
                                                     asset_class="a_share", actions=("query", "local"),
                                                     principal="local"))
        self.assertFalse(routes)
        self.assertEqual(reasons.get("sina_tencent"), "upstream_disabled")
        tushare = self.catalog.get("local", "tushare_pro")
        self.assertEqual(tushare.rights("BSE", "daily_ohlcv", "tushare")["query"], "unknown")
        self.assertEqual(PERSONAL["query"], "allow")

    def test_explicit_unknown_personal_action_is_not_overridden(self):
        self.change("sina_tencent", "unknown-query", scope={"rights": {"query": "unknown"}})
        self.assertEqual(self.decide("CN", ("query",)), "unknown")
        self.assertEqual(self.decide("BSE", ("query",)), "unknown")
        self.assertEqual(self.decide("BSE", ("local",)), "allow")

    def test_extra_account_contract_and_cn_top_rights_stay_isolated(self):
        extra = self.create("sina-extra", adapter="sina_tencent")
        req = DataRequest("quote_snapshot", "920185", market="BSE", asset_class="a_share",
                          actions=("query", "local"), principal="local")
        self.assertEqual(self.catalog.get("local", extra).decide(req, "tencent", self.now), "unknown")
        self.assertEqual(self.decide("BSE"), "allow")
        self.change("sina_tencent", "cn-backtest", scope={"rights": {"backtest": "allow"}})
        self.assertEqual(self.catalog.get("local", "sina_tencent").rights("CN", "daily_ohlcv", "sina")["backtest"], "allow")
        self.assertEqual(self.catalog.get("local", "sina_tencent").rights("HKEX", "daily_ohlcv", "tencent")["backtest"], "unknown")
        self.db.execute("update data_source_connections set scope_json=? where connection_id='sina_tencent'",
                        ('{"basis":"contract"}',))
        self.assertEqual(self.decide("BSE"), "unknown")
        self.assertEqual(self.decide("CN"), "unknown")


class StrategyRecovery(Agreements):
    def setUp(self):
        super().setUp()
        from source_fixtures import directory
        directory(self.service)
        self.strategies = self.service.strategies

    def create_strategy(self, name="恢复用策略", securities=None, bind_sources=True, *, custom=None):
        from uuid import uuid4
        key = uuid4().hex
        n = 10 + len(self.strategies.read("owner")["strategies"])
        code, preview = self.call("/strategies/prepare", dict(
            session_id="web", action="create", request_key=key,
            payload=custom or dict(name=name, kind="momentum", params={"n": n},
                         direction="利好", securities=securities or [dict(code="600519", name="贵州茅台")],
                         rationale="合成回测")))
        self.assertEqual(code, 200, preview)
        body = dict(session_id="web", request_key=key, preview_id=preview["preview_id"])
        if bind_sources is not None:
            body["bind_sources"] = bind_sources
        code, result = self.call("/strategies/commit", body)
        self.assertEqual(code, 200, result)
        return preview, result

    def close_extra_accounts(self):
        self.update(self.a, enabled=False)
        self.update(self.b, enabled=False)

    def unbind(self, *sids):
        from huohuo.data_plane.agreement_targets import lookup
        from huohuo.data_plane.agreements import save
        with self.store.transaction():
            for sid in sids:
                target = lookup(self.registry, "owner", "strategy/" + sid)
                if target.current:
                    save(self.registry, target, [], "unbind-" + sid)

    def pending_items(self):
        return [{"target": t["key"], "version": t["version"]}
                for t in self.api("inventory")["targets"]
                if t["kind"] == "strategy" and t["status"] != "ready"]

    def test_create_preview_recommends_sources_and_commit_binds_when_ready(self):
        preview, result = self.create_strategy()
        self.assertIn("source_plan", preview)
        sid = result["strategy"]["id"]
        issue = self.strategies.read("owner")["automation"]["source_issues"][sid]
        self.assertTrue(preview["source_plan"]["ready"])
        self.assertIn("自动以回测截止日", preview["summary"])
        self.assertTrue(result["strategy"]["auto_shadow"])
        self.assertEqual(result["source_bind"]["status"], "bound")
        self.assertEqual(issue["status"], "ready")
        self.assertNotIn("conn_", preview["summary"])

    def test_changed_source_at_commit_saves_strategy_without_applying_old_grants(self):
        from uuid import uuid4
        self.close_extra_accounts()
        key = uuid4().hex
        code, preview = self.call("/strategies/prepare", dict(
            session_id="web", action="create", request_key=key,
            payload=dict(name="确认前变更", kind="momentum", params={"n": 12}, direction="利好",
                         securities=[dict(code="600519", name="贵州茅台")], rationale="合成回测")))
        self.assertEqual(code, 200, preview)
        grants = preview["source_plan"]["grants"]
        self.assertTrue(grants)
        self.update(grants[0]["connection_id"], enabled=False)
        before = {g["connection_id"]: self.catalog.get("owner", g["connection_id"]).revision
                  for g in grants}
        code, saved = self.call("/strategies/commit", dict(
            session_id="web", request_key=key, preview_id=preview["preview_id"], bind_sources=True))
        self.assertEqual(code, 200, saved)
        self.assertEqual(saved["source_bind"]["status"], "changed")
        self.assertEqual(self.target(saved["strategy"]["id"])["status"], "waiting_for_binding")
        for cid, revision in before.items():
            self.assertEqual(self.catalog.get("owner", cid).revision, revision)

    def test_batch_recommends_and_binds_two_unbound_strategies(self):
        _, first = self.create_strategy("批量甲")
        _, second = self.create_strategy("批量乙")
        self.unbind(first["strategy"]["id"], second["strategy"]["id"])
        items = self.pending_items()
        self.assertEqual(len(items), 2)
        preview = self.preview("bind_many", items=items)
        self.assertEqual(preview["plan"]["operation"], "bind_many")
        result = self.apply(preview)
        self.assertEqual(result["status"], "committed")
        issues = self.strategies.read("owner")["automation"]["source_issues"]
        self.assertEqual(issues[first["strategy"]["id"]]["status"], "ready")
        self.assertEqual(issues[second["strategy"]["id"]]["status"], "ready")

    def test_fresh_permissions_bind_stock_and_etf_together(self):
        from unittest.mock import patch
        from huohuo.research_entities import security_search as search
        from test_security_strategy import instrument
        self.close_extra_accounts()
        real = search.cached_name
        etf = instrument()
        with patch.object(search, "cached_name", side_effect=lambda code, **kw: etf if code == "513180" else real(code, **kw)):
            _, stock = self.create_strategy("股票策略", bind_sources=False)
            _, fund = self.create_strategy("ETF策略", securities=[dict(
                code="513180", name="合成ETF",
                security={k: etf[k] for k in ("entity_id", "instrument_key", "identity_version")})],
                bind_sources=False)
        stock_id, fund_id = stock["strategy"]["id"], fund["strategy"]["id"]
        issues = self.strategies.read("owner")["automation"]["source_issues"]
        self.assertNotEqual(issues[stock_id]["status"], "ready")
        self.assertNotEqual(issues[fund_id]["status"], "ready")
        items = self.pending_items()
        self.assertEqual({item["target"] for item in items},
                         {"strategy/" + stock_id, "strategy/" + fund_id})
        preview = self.preview("bind_many", items=items)
        self.assertEqual(len(preview["plan"]["items"]), 2)
        self.assertTrue(any(item.get("grants") for item in preview["plan"]["items"]))
        self.assertTrue(any("本地回测" in note for item in preview["plan"]["items"]
                            for note in item.get("grant_notes") or []))
        grants = [g for item in preview["plan"]["items"] for g in item["grants"]]
        before = [self.catalog.get("owner", g["connection_id"]).rights(
            g["market"], g["capability"], g["upstream"]) for g in grants]
        result = self.apply(preview)
        self.assertEqual(result["status"], "committed")
        self.assertEqual(len(result["items"]), 2)
        issues = self.strategies.read("owner")["automation"]["source_issues"]
        self.assertEqual(issues[stock_id]["status"], "ready")
        self.assertEqual(issues[fund_id]["status"], "ready")
        for grant, rights in zip(grants, before):
            self.assertFalse({"model", "session", "notify"} & grant["rights"].keys())
            current = self.catalog.get("owner", grant["connection_id"]).rights(
                grant["market"], grant["capability"], grant["upstream"])
            self.assertEqual(current, {**rights, **grant["rights"]})

    def test_bind_many_rejects_smuggled_fields_and_keeps_existing_agreements(self):
        _, first = self.create_strategy("已约定策略")
        _, second = self.create_strategy("待恢复策略", bind_sources=False)
        kept = self.target(first["strategy"]["id"])
        self.assertEqual(kept["status"], "ready")
        pending = self.pending_items()
        self.assertEqual(len(pending), 1)
        code, body = self.call("/data-plane/agreements", dict(
            action="preview", session_id="web", operation="bind_many",
            items=[{**pending[0], "grants": [{"connection_id": self.a, "revision": 1,
                                              "market": "CN", "capability": "news",
                                              "upstream": "eastmoney", "rights": {"notify": "allow"}}]}]))
        self.assertEqual(code, 400, body)
        code, body = self.call("/data-plane/agreements", dict(
            action="preview", session_id="web", operation="bind_many",
            items=[{"target": kept["key"], "version": kept["version"],
                    "bindings": kept.get("needs")}]))
        self.assertEqual(code, 400, body)
        preview = self.preview("bind_many", items=[
            {"target": kept["key"], "version": kept["version"]}, pending[0]])
        self.assertEqual(len(preview["plan"]["items"]), 1)
        self.assertEqual(preview["plan"]["skipped"][0]["target"], kept["key"])
        self.apply(preview)
        after = self.target(first["strategy"]["id"])
        self.assertEqual(after["agreement_version"], kept["agreement_version"])
        self.assertEqual(after["status"], "ready")
        self.assertEqual(self.strategies.read("owner")["automation"]["source_issues"]
                         [second["strategy"]["id"]]["status"], "ready")

    def test_failed_bind_rolls_back_grants(self):
        from unittest.mock import patch
        from huohuo.execution import Conflict
        self.close_extra_accounts()
        preview, created = self.create_strategy("回滚策略", bind_sources=False)
        self.assertTrue(preview["source_plan"]["grants"])
        grants_before = {cid: self.catalog.get("owner", cid).scope
                         for cid in ("sina_tencent", "baostock", "akshare")}
        items = self.pending_items()
        plan = self.preview("bind_many", items=items)
        with patch("huohuo.data_plane.agreements.save", side_effect=Conflict("模拟保存失败")):
            code, body = self.call("/data-plane/agreements", dict(
                action="commit", session_id="web", confirmation=plan["confirmation"]))
        self.assertEqual(code, 409, body)
        for cid, scope in grants_before.items():
            self.assertEqual(self.catalog.get("owner", cid).scope, scope)
        self.assertNotEqual(
            self.strategies.read("owner")["automation"]["source_issues"][created["strategy"]["id"]]["status"],
            "ready")

    def test_save_strategy_without_expanding_grants(self):
        self.close_extra_accounts()
        preview, result = self.create_strategy("只保存", bind_sources=False)
        self.assertEqual(result.get("source_bind", {}).get("status"), "skipped")
        sid = result["strategy"]["id"]
        self.assertNotEqual(self.strategies.read("owner")["automation"]["source_issues"][sid]["status"], "ready")
        self.assertIn("只保存策略", preview["summary"])
        self.assertNotIn("backtest", preview["summary"])

    def test_chat_grant_preview_lists_model_rights_without_retention(self):
        self.close_extra_accounts()
        account = self.catalog.get("owner", "sina_tencent")
        preview = self.preview("grant_chat", connection_id="sina_tencent",
                               market="HKEX", capability="daily_ohlcv")
        rights = {a for g in preview["plan"]["grants"] for a in g["rights"]}
        self.assertEqual({g["upstream"] for g in preview["plan"]["grants"]}, {"tencent"})
        self.assertTrue({"model", "session", "evidence"} <= rights)
        self.assertNotIn("retain", rights)
        self.assertNotIn("notify", rights)
        self.assertTrue(any("发送给模型" in note for note in preview["plan"]["grant_notes"]))
        self.apply(preview)
        after = self.catalog.get("owner", "sina_tencent")
        self.assertEqual(after.rights("HKEX", "daily_ohlcv", "tencent")["model"], "allow")
        self.assertEqual(after.rights("HKEX", "daily_ohlcv", "tencent")["retain"], "unknown")
        self.assertEqual(account.revision + 1, after.revision)

    def test_omitted_bind_sources_does_not_expand_grants(self):
        self.close_extra_accounts()
        preview, result = self.create_strategy("省略授权", bind_sources=None)
        self.assertTrue(preview["source_plan"].get("grants"))
        self.assertEqual(result.get("source_bind", {}).get("status"), "skipped")
        sid = result["strategy"]["id"]
        issue = self.strategies.read("owner")["automation"]["source_issues"][sid]
        self.assertEqual(issue["recover"], "bind")
        self.assertNotEqual(issue["status"], "ready")
        account = self.catalog.get("owner", "sina_tencent")
        self.assertNotEqual(account.rights("CN", "daily_ohlcv", "sina").get("backtest"), "allow")

    def test_omitted_bind_sources_still_matches_when_grants_are_sufficient(self):
        self.create_strategy("先确认范围")
        preview, result = self.create_strategy("权限已够", bind_sources=None)
        self.assertTrue(preview["source_plan"]["ready"])
        self.assertEqual(preview["source_plan"]["grants"], [])
        self.assertEqual(result["source_bind"]["status"], "bound")

    def test_broken_agreement_and_unrecommendable_sources_do_not_enter_batch(self):
        _, created = self.create_strategy("已约定后失效")
        sid = created["strategy"]["id"]
        self.assertEqual(self.strategies.read("owner")["automation"]["source_issues"][sid]["status"], "ready")
        for cid in (self.a, self.b, "sina_tencent", "baostock", "akshare"):
            self.update(cid, enabled=False)
        issue = self.strategies.read("owner")["automation"]["source_issues"][sid]
        self.assertEqual(issue["status"], "unavailable")
        self.assertEqual(issue["recover"], "configure")
        target = self.target(sid)
        code, body = self.call("/data-plane/agreements", dict(
            action="preview", session_id="web", operation="bind_many",
            items=[{"target": target["key"], "version": target["version"]}]))
        self.assertEqual(code, 400, body)
        self.assertIn("推荐来源", str(body))

    def test_contract_scope_is_rejected_before_grant_preview(self):
        self.close_extra_accounts()
        self.update("sina_tencent", enabled=True)
        with self.store.transaction():
            self.store._connect().execute(
                "update data_source_connections set scope_json=? where principal='owner' and connection_id='sina_tencent'",
                ('{"basis":"contract"}',))
        code, body = self.call("/data-plane/agreements", dict(
            action="preview", session_id="web", operation="grant_chat",
            connection_id="sina_tencent", market="HKEX", capability="daily_ohlcv"))
        self.assertEqual(code, 400, body)
        self.assertIn("合同", str(body))
        _, created = self.create_strategy("合同来源", bind_sources=False)
        rec = self.target(created["strategy"]["id"]).get("recommendation") or {}
        self.assertFalse(any(g.get("connection_id") == "sina_tencent" for g in rec.get("grants") or []))

    def change_schedule(self, **changes):
        from huohuo.strategies.schedule import DEFAULT, read
        from test_agreed_strategies import PeriodicTests
        policy = read(self.strategies, "owner")
        data = {k: policy[k] for k in DEFAULT}
        data.update(actions=["backtest"], event_candidates=False, archive_recall=False, **changes)
        PeriodicTests.strategy_command(self, "schedule", data)

    def test_time_change_then_rejoin_can_rebind_old_versions(self):
        _, a = self.create_strategy("已确认甲")
        _, b = self.create_strategy("已确认乙")
        ids = [item["strategy"]["id"] for item in (a, b)]
        self.change_schedule(daily_time="17:23")
        self.change_schedule(strategy_ids=ids[:1])
        self.change_schedule(strategy_ids=ids)
        for sid in ids:
            t = self.target(sid)
            self.assertGreater(t["agreement_version"], 0)
            self.assertEqual(t["status"], "waiting_for_binding")
            self.assertEqual(t["issue"]["recover"], "bind")
        plan = self.preview("bind_many", items=self.pending_items())
        self.assertEqual(len(plan["plan"]["items"]), 2)
        self.assertEqual(len(self.apply(plan)["items"]), 2)
        self.assertEqual([self.target(sid)["status"] for sid in ids], ["ready", "ready"])

    def test_create_without_automatic_enrollment_never_offers_to_grant(self):
        self.create_strategy("仅此一项", bind_sources=False)
        for enabled in (True, False):
            self.change_schedule(enabled=enabled)
            preview, result = self.create_strategy("未入计划" + str(enabled))
            self.assertNotIn("source_plan", preview)
            self.assertNotIn("同时确认推荐", preview["summary"])
            self.assertIn("未加入" if enabled else "已关闭", preview["summary"])
            self.assertEqual(result["source_bind"]["status"], "skipped")
            self.assertIn("未加入" if enabled else "已关闭", result["source_bind"]["reason"])

    def test_recommendation_obeys_only_even_if_another_account_has_more_rights(self):
        self.command("route", market="CN", capability="daily_ohlcv", mode="only",
                     connections=["baostock"], expected_revision=0)
        preview, _ = self.create_strategy(bind_sources=False)
        daily = next(b for b in preview["source_plan"]["bindings"] if "daily_ohlcv" in b["key"])
        self.assertEqual(daily["primary"]["connection_id"], "baostock")
        self.assertNotIn("backup", daily)
        self.update("baostock", enabled=False)
        preview, _ = self.create_strategy("默认停用", bind_sources=False)
        self.assertFalse(preview["source_plan"]["ready"])

    def mixed_batch(self):
        from test_strategy_composable import strategy_payload
        self.close_extra_accounts()
        for cap in ("daily_ohlcv", "intraday_ohlcv"):
            self.command("route", market="CN", capability=cap, mode="only",
                         connections=["baostock"], expected_revision=0)
        payload = strategy_payload()
        payload["rule"]["timeframe"] = "30m"
        self.create_strategy("日线", bind_sources=False)
        self.create_strategy(custom=payload, bind_sources=False)
        plan = self.preview("bind_many", items=self.pending_items())
        self.assertEqual(len(plan["plan"]["items"]), 2)
        self.assertEqual({g["capability"] for i in plan["plan"]["items"] for g in i["grants"]},
                         {"daily_ohlcv", "intraday_ohlcv", "trading_calendar"})
        return plan

    def test_batch_can_grant_distinct_rights_on_the_same_connection(self):
        plan = self.mixed_batch()
        result = self.apply(plan)
        self.assertEqual(result["failed"], [])
        self.assertEqual(self.pending_items(), [])
        self.assertEqual(self.apply(plan), result)

    def test_partial_failure_reverts_only_its_unique_grant(self):
        from unittest.mock import patch
        from huohuo.data_plane.agreements import save
        from huohuo.execution import Conflict
        plan = self.mixed_batch()
        def fail_minute(registry, target, bindings, op):
            if any(n["capability"] == "intraday_ohlcv" for n in target.needs):
                raise Conflict("模拟分钟策略保存失败")
            return save(registry, target, bindings, op)
        with patch("huohuo.data_plane.agreements.save", side_effect=fail_minute):
            result = self.apply(plan)
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["failed"][0]["reason"], "模拟分钟策略保存失败")
        account = self.catalog.get("owner", "baostock")
        self.assertEqual(account.rights("CN", "daily_ohlcv", "baostock")["backtest"], "allow")
        self.assertEqual(account.rights("CN", "intraday_ohlcv", "baostock")["backtest"], "unknown")


class ChatGrantTests(Agreements):
    def grant(self, cid="sina_tencent", market="HKEX", cap="daily_ohlcv", *, status=200, **extra):
        return self.api("preview", status, operation="grant_chat", session_id="web",
                        connection_id=cid, market=market, capability=cap, **extra)

    def test_chat_grant_uses_selected_adapter_when_two_share_cninfo(self):
        from huohuo.data_plane.routing import plan
        from huohuo.data_plane.source_recommend import CHAT
        for cap in ("announcements", "company_profile"):
            with self.subTest(capability=cap):
                before = self.catalog.get("owner", "cninfo")
                preview = self.grant("akshare", "CN", cap, upstream="cninfo")
                self.assertEqual([g["connection_id"] for g in preview["plan"]["grants"]], ["akshare"])
                self.apply(preview)
                self.assertEqual(self.catalog.get("owner", "cninfo").revision, before.revision)
                req = DataRequest(cap, "600519", principal="owner", actions=CHAT,
                                  market="CN", asset_class="a_share", upstream="cninfo")
                routes, _ = plan(self.registry, req, binding=True)
                self.assertEqual([r.account.connection_id for r in routes], ["akshare"])

    def test_chat_grant_cannot_bypass_only_or_disabled_direct_cninfo(self):
        self.command("route", market="CN", capability="announcements", mode="only",
                     connections=["cninfo"], expected_revision=0)
        self.grant("akshare", "CN", "announcements", upstream="cninfo", status=400)
        self.grant("cninfo", "CN", "announcements", upstream="cninfo")
        self.update("cninfo", enabled=False)
        self.grant("akshare", "CN", "company_profile", upstream="cninfo", status=400)

    def test_cannot_grant_disabled_unconfigured_or_restored_sources(self):
        self.update("sina_tencent", enabled=False)
        self.grant(status=400)
        self.grant("tushare_pro", "CN", status=400)
        self.grant("directory", "CN", "company_universe", status=400)
        self.grant("directory", "CN", "security_directory", status=400)
        self.registry.epoch = "restored"
        self.assertIsNone(self.catalog._row("owner", "baostock"))
        self.grant("baostock", "CN", status=400)
        self.assertIsNone(self.catalog._row("owner", "baostock"))

    def test_chat_cannot_grant_restricted_sessions_or_blocked_upstreams(self):
        for scope in ({"fields": ["price"]}, {"recipients": ["test"]}, {"starts_at": 2500000000},
                      {"expires_at": 2500000000}, {"expires_at": 1}):
            self.update("sina_tencent", scope=scope)
            self.grant(status=400)
        self.update("sina_tencent", scope={})
        self.command("upstream", upstream="tencent", enabled=False, expected_revision=0)
        self.grant(status=400)
        self.update("cninfo", enabled=False)
        self.grant("akshare", "CN", "announcements", status=400)

    def test_chat_explicit_upstream_only_and_no_implicit_siblings(self):
        self.grant("akshare", "CN", status=400)
        self.grant("akshare", "CN", status=400, upstream="tencent")
        self.update("akshare", scope={"rules": [
            dict(market="CN", capability="daily_ohlcv", upstream="eastmoney", rights={"model":"deny"})]})
        self.apply(self.grant("akshare", "CN", upstream="sina"))
        c = self.catalog.get("owner", "akshare")
        self.assertEqual(c.rights("CN","daily_ohlcv","sina")["model"], "allow")
        self.assertEqual(c.rights("CN","daily_ohlcv","eastmoney")["model"], "deny")

    def test_legacy_wildcard_unknown_must_not_produce_false_success(self):
        self.update("akshare", scope={"rules": [
            dict(market="CN", capability="daily_ohlcv", rights={"model":"unknown", "retain":"deny"})]})
        preview = self.grant("akshare", "CN", upstream="sina")
        self.assertEqual([g["upstream"] for g in preview["plan"]["grants"]], ["sina"])
        self.apply(preview)
        c = self.catalog.get("owner", "akshare")
        self.assertEqual(c.rights("CN","daily_ohlcv","sina")["model"], "allow")
        self.assertEqual(c.rights("CN","daily_ohlcv","sina")["retain"], "deny")
        self.assertEqual(c.rights("CN","daily_ohlcv","eastmoney")["model"], "unknown")
        self.update("sina_tencent", scope={"rules": [
            dict(market="HKEX", capability="daily_ohlcv", rights={"model":"unknown"})]})
        self.apply(self.grant())
        self.assertEqual(self.catalog.get("owner","sina_tencent").rights(
            "HKEX","daily_ohlcv","tencent")["model"], "allow")

    def test_upstream_revision_is_checked_again_at_commit(self):
        preview = self.grant()
        self.command("upstream", upstream="tencent", enabled=False, expected_revision=0)
        self.command("upstream", upstream="tencent", enabled=True, expected_revision=1)
        self.apply(preview, 409)
