"""One confirmation for a complete, versioned dependency set, never a chain of API calls."""
from unittest.mock import patch

from huohuo.contracts import Invalid
from huohuo.execution import Conflict
from huohuo.strategies.storage import Documents
from huohuo.strategies.schedule import read
from test_agreed_strategies import StrategyFixture
from test_source_agreements import Agreements, RIGHTS


class Removal:
    def impact(self, cid=None):
        return self.api("impact",connection_id=cid or self.a)

    def choice(self,item,action,bindings=None):
        return {"target":item["key"],"version":item["version"],"action":action,
                **({"bindings":bindings} if bindings is not None else {}),
                **({"ack":item["confirmations"][action]} if action in item["confirmations"] else {})}

    def remove(self,impact,choices,**kwargs):
        return self.preview("remove", connection_id=impact["connection_id"],
            expected_revision=impact["revision"], impact_version=impact["version"], choices=choices, **kwargs)

    def pause_all(self,impact):
        return self.remove(impact,[self.choice(i,"pause") for i in impact["items"]])


class RemovalTests(Removal,Agreements):
    def test_switch_or_detach_requires_the_retained_accounts_own_approved_endpoint(self):
        def calendar(name, path):
            return self.command("add", adapter_id="tushare_pro", name=name, enabled=True,
                config={"token": "synthetic-only", "endpoint": "https://example.invalid/" + path},
                scope={"rights": RIGHTS})["connection_id"]

        first, second = calendar("主日历", "one"), calendar("备用日历", "two")
        mid = self.create("交易日提醒", rule={
            "mode": "due_reminder", "time": "10:00", "trading_days_only": True,
        })
        self.bind(mid, first, second)
        for removed, retained, path, action in (
            (first, second, "one", "switch"), (second, first, "two", "detach"),
        ):
            with self.subTest(action=action):
                original = self.impact(removed)
                plan = self.remove(original, [self.choice(original["items"][0], action)])
                self.update(retained, config={"endpoint": "https://example.invalid/" + path},
                            scope={"rights": RIGHTS}, enabled=True)
                self.apply(plan, 409)
                row = self.impact(removed)["items"][0]
                self.assertNotIn(action, row["allowed"])
                self.assertIn("rebind", row["allowed"])
                self.assertNotIn("alternative", row)
                self.update(retained, config={"endpoint": "https://example.invalid/" +
                            ("one" if retained == first else "two")}, scope={"rights": RIGHTS}, enabled=True)
                self.assertIn(action, self.impact(removed)["items"][0]["allowed"])
        self.assertEqual(self.target(mid)["agreement_version"], 1)

    def test_backup_expires_before_the_plan_without_an_account_edit(self):
        mid = self.create()
        expires = int(self.registry._clock()) + 60
        self.update(self.b, scope={"rights": RIGHTS, "expires_at": expires})
        self.bind(mid, self.a, self.b)
        impact = self.impact()
        plan = self.remove(impact, [self.choice(impact["items"][0], "switch")])
        self.assertLess(expires, plan["confirmation"]["expires_at"])
        with patch.object(self.registry, "_clock", return_value=expires):
            self.apply(plan, 409)
            current = self.impact()
            self.assertEqual(current["revision"], impact["revision"])
            self.assertNotIn("switch", current["items"][0]["allowed"])
            self.assertEqual(self.target(mid)["agreement_version"], 1)
            result = self.api("result", session_id="web", confirmation=plan["confirmation"])
            self.assertEqual(result["status"], "not_committed")

    def test_removal_confirmation_and_receipt_stay_with_the_original_user_and_session(self):
        from huohuo.data_plane.agreements import command

        mid = self.create()
        self.bind(mid, self.a)
        plan = self.pause_all(self.impact())
        token = plan["confirmation"]
        with self.assertRaises(Conflict):
            command(self.registry, "another-owner", {
                "action": "commit", "session_id": "web", "confirmation": token,
            })
        self.assertEqual(self.target(mid)["state"], "tracking")
        receipt = self.apply(plan)
        query = {key: token[key] for key in ("operation_id", "plan_digest")}
        self.api("result", 409, session_id="other-session", **query)
        other = command(self.registry, "another-owner", {
            "action": "result", "session_id": "web", **query,
        })
        self.assertEqual(other, {"operation_id": token["operation_id"], "status": "not_committed"})
        self.assertEqual(self.api("result", session_id="web", **query), receipt)

    def test_legacy_bypass_stale_choices_and_idempotent_receipt(self):
        first = self.create()
        self.bind(first,self.a,self.b)
        old = self.impact()
        self.assertEqual(old["counts"]["switch"],1)
        with self.assertRaises(Conflict):
            self.command("remove",connection_id=self.a,expected_revision=old["revision"])
        plan = self.remove(old,[self.choice(old["items"][0],"switch")])
        second = self.create()
        self.bind(second,self.a)
        self.apply(plan,409)
        self.assertEqual(self.target(first)["agreement_version"],1)
        updated = self.impact()
        self.remove(updated,[self.choice(updated["items"][0],"switch")],status=400)
        choices = [self.choice(t,"switch" if t["id"]==first else "pause") for t in updated["items"]]
        preview = self.remove(updated,choices)
        self.update(self.b,enabled=False)
        self.apply(preview,409)
        self.assertEqual(self.core.get("owner",second)["mandate"]["status"],"tracking")
        self.update(self.b,enabled=True)
        updated = self.impact()
        choices = [self.choice(t,"switch" if t["id"]==first else "pause") for t in updated["items"]]
        plan = self.remove(updated,choices)
        self.apply(plan,409,"wrong")
        receipt = self.apply(plan)
        self.assertEqual(self.apply(plan),receipt)
        self.assertEqual(self.api("result",session_id="web",confirmation=plan["confirmation"]),receipt)
        self.assertEqual(self.target(first)["needs"][0]["primary"]["connection_id"],self.b)
        self.assertEqual(self.target(second)["status"],"waiting_for_binding")
        view = self.core.get("owner",second)
        self.assertEqual(view["mandate"]["status"],"paused")
        with self.assertRaises(Invalid):
            self.core.command("owner",second,"resume",{"expected_generation":view["generation"],
                "expected_revision":view["mandate"]["current_revision"],"request_key":"no-silent-resume"})
        self.assertNotEqual(self.a,self.account("主账户"))
        self.assertEqual(self.target(second)["status"],"waiting_for_binding")

    def test_disabled_backup_and_preferences_no_mutation_on_cancel_or_failure(self):
        first,second = self.create(),self.create()
        self.bind(first,self.b,self.a)
        self.bind(second,self.a)
        view = self.core.get("owner",first)
        self.core.command("owner",first,"pause",{"expected_generation":view["generation"],
             "expected_revision":view["mandate"]["current_revision"],"request_key":"pause-this-task"})
        self.command("route",market="CN",capability="quote_snapshot",mode="only",
                     connections=[self.a],expected_revision=0)
        self.update(self.a,enabled=False)
        original = self.impact()
        self.assertEqual(len(original["items"]),2)
        self.assertEqual(len(original["routes"]),1)
        choices = [self.choice(t,"detach" if t["id"]==first else "end") for t in original["items"]]
        plan = self.remove(original,choices)
        self.assertEqual(original,self.impact())
        with patch.object(self.catalog,"save_receipt",side_effect=RuntimeError("rollback")):
            from huohuo.data_plane.agreements import command
            with self.assertRaises(RuntimeError):
                command(self.registry,"owner",dict(action="commit",session_id="web",confirmation=plan["confirmation"]))
        self.assertEqual(original,self.impact())
        self.assertFalse(self.catalog.get("owner",self.a).enabled)
        self.apply(plan)
        self.assertTrue(self.catalog.get("owner",self.b).enabled)
        self.assertEqual(self.catalog.routes("owner","personal")[0]["connections"],[])
        self.assertEqual(self.target(first)["state"],"paused")
        self.assertNotIn("backup",self.target(first)["needs"][0])
        self.assertEqual(self.core.get("owner",second)["mandate"]["status"],"ended")

    def test_expired_or_tampered_preview(self):
        mid = self.create()
        self.bind(mid,self.a)
        preview = self.pause_all(self.impact())
        with patch.object(self.registry,"_clock",return_value=preview["confirmation"]["expires_at"]):
            self.apply(preview,409)
        preview["confirmation"]["request"]["choices"][0]["action"] = "end"
        self.apply(preview,409)
        self.assertEqual(self.target(mid)["state"],"tracking")


class CombinedTests(Removal,StrategyFixture):
    def test_ten_objects_member_and_shadow_are_one_row(self):
        mids = [self.create(f"委托{i}") for i in range(8)]
        for i,mid in enumerate(mids):
            self.bind(mid,self.a,self.b if i < 5 else None)
        s1,s2 = [self.strategy(name)["id"] for name in ("定期验证","合成模拟")]
        self.bind_strategy(s1,self.a)
        self.bind_strategy(s2,self.a)
        docs = Documents(self.store,"owner")
        with self.store.transaction():
            docs.set("shadows","meta:"+s2,{"trajectory_id":"original"})
        original = read(self.strategies,"owner")
        impact = self.impact()
        counts = impact["counts"]
        self.assertEqual((len(impact["items"]),counts["switch"],counts["strategy"],counts["shadow"]),(10,5,2,1))
        choices = []
        for item in impact["items"]:
            key = item["id"]
            if key == s1:
                choices.append(self.choice(item,"rebind",self.strategy_selection(item,self.b)))
            elif key == s2:
                self.assertNotIn("switch",item["allowed"])
                self.assertNotIn("exclude",item["allowed"])
                choices.append(self.choice(item,"retire"))
            elif key in mids[:5]:
                choices.append(self.choice(item,"switch"))
            else:
                choices.append(self.choice(item,"end" if key==mids[-1] else "pause"))
        preview = self.remove(impact,choices)
        self.assertEqual(len(preview["plan"]["items"]),10)
        self.assertEqual(self.impact(),impact)
        self.assertEqual(len(self.apply(preview)["items"]),10)
        plan = read(self.strategies,"owner")
        self.assertEqual(plan["strategy_ids"],[s1])
        self.assertEqual(plan["revision"],original["revision"]+1)
        self.assertEqual(plan["daily_time"],original["daily_time"])
        self.assertTrue(plan["enabled"])
        self.assertEqual(docs.get("strategies",s2)["status"],"retired")
        self.assertEqual(docs.get("shadows","meta:"+s2)["trajectory_id"],"original")
        from huohuo.strategies.schedule import DEFAULT
        payload={k:plan[k] for k in DEFAULT}
        payload.update(strategy_ids=[s1,s2],actions=["backtest"])
        status,_=self.call("/strategies/prepare",dict(session_id="web",action="schedule",
                           request_key="do-not-restart-retired",payload=payload))
        self.assertEqual(status,400)
        self.assertEqual(self.target(s1)["status"],"ready")
        self.assertEqual(self.core.get("owner",mids[-1])["mandate"]["status"],"ended")
        self.assertEqual([self.target(mid)["state"] for mid in mids[5:7]],["paused","paused"])

    def test_individual_delete_acknowledgement_and_last_member(self):
        sid = self.strategy("单独确认删除")["id"]
        self.bind_strategy(sid,self.a)
        docs = Documents(self.store,"owner")
        impact = self.impact()
        item = impact["items"][0]
        choice = self.choice(item,"delete")
        self.assertIn("ack",choice)
        self.remove(impact,[{k:v for k,v in choice.items() if k!="ack"}],status=400)
        plan = self.remove(impact,[choice])
        self.assertIsNotNone(docs.get("strategies",sid))
        self.assertIsNone(docs.get("deleted_strategies",sid))
        self.apply(plan)
        self.assertIsNone(docs.get("strategies",sid))
        self.assertEqual(docs.get("deleted_strategies",sid)["strategy"]["id"],sid)
        new = read(self.strategies,"owner")
        self.assertFalse(new["enabled"] or new["strategy_ids"] or new["next_at"] or new["default_enrollment"])

    def test_roll_back_each_domain_step_and_keep_other_plan_members(self):
        from huohuo.data_plane import agreements, source_removal
        from huohuo.strategies import deletion
        from huohuo.research_partner import strategy_plans
        docs = Documents(self.store,"owner")
        s1,s2 = [self.strategy(name)["id"] for name in ("要删除","不受影响")]
        self.bind_strategy(s1,self.a)
        self.bind_strategy(s2,self.b)
        self.bind(self.create(),self.a,self.b)
        self.command("route",market="CN",capability="quote_snapshot",connections=[self.a,self.b],
                     expected_revision=0,mode="prefer")
        self.update(self.a,enabled=False)
        impact = self.impact()
        p = self.remove(impact,[self.choice(i,"delete" if i["id"]==s1 else "switch") for i in impact["items"]])
        request = dict(action="commit",session_id="web",confirmation=p["confirmation"])
        for module, name in ((agreements,"save"), (strategy_plans,"apply"), (deletion,"delete_strategy"),
                             (source_removal,"_preferences"),(source_removal,"_remove_account"),
                             (self.catalog,"save_receipt")):
            fn = getattr(module,name)
            def fail(*args,**kwargs):
                fn(*args,**kwargs)
                raise RuntimeError("injected")
            with self.subTest(name=name), patch.object(module,name,side_effect=fail):
                with self.assertRaises(RuntimeError):
                    agreements.command(self.registry,"owner",request)
                self.assertEqual(self.impact(),impact)
                self.assertIsNone(docs.get("deleted_strategies",s1))
                self.assertFalse(self.catalog.get("owner",self.a).enabled)
        self.apply(p)
        self.assertEqual(self.target(s2)["status"],"ready")
        self.assertEqual(read(self.strategies,"owner")["strategy_ids"],[s2])
        self.assertEqual(self.catalog.routes("owner","personal")[0]["connections"],[self.b])


class OwnerTests(Removal,Agreements):
    def test_same_provider_definition_and_separate_secrets(self):
        from test_data_plane_http_custom import spec
        provider = "shared_api"
        self.registry.register_custom_provider("owner",dict(provider_id=provider,provider_kind="http_custom",
            display_name="共用定义", endpoint_url="https://example.invalid/quotes", custom_spec=spec("bearer")))
        self.update(provider,config={"api_key":"local-only-A"},enabled=True)
        other = self.command("add",adapter_id=provider,config={"api_key":"local-only-B"},
                             enabled=True,name="第二账户")["connection_id"]
        with self.assertRaises(Conflict):
            self.registry.delete_custom_provider("owner",provider)
        view = self.impact(provider)
        self.assertEqual(view["shared"],1)
        self.remove(view,[],delete_definition=True,status=400)
        first = self.remove(view,[])
        self.assertNotIn("local-only",str(first)+str(self.catalog.view("owner")))
        self.apply(first)
        with self.assertRaises(Invalid):
            self.catalog.get("owner",provider)
        self.assertEqual(self.registry.get_runtime_config("owner",other)["api_key"],"local-only-B")
        self.assertTrue(self.catalog.get("owner",other).enabled)
        self.assertIsNotNone(self.registry.get_provider(provider,"owner"))
        last = self.impact(other)
        self.assertEqual(last["shared"],0)
        self.apply(self.remove(last,[],delete_definition=True))
        self.assertIsNone(self.registry.get_provider(provider,"owner"))

    def test_global_position_risk_restart_or_repost_does_not_resurrect(self):
        from test_position_risk_inheritance import PositionRiskInheritanceTest as Fixture
        from test_agreed_execution import Checks
        from huohuo.data_plane import SinaTencentProvider
        from types import SimpleNamespace
        owner = SimpleNamespace(inv=self.core.investment,config=Fixture.config.__get__(self))
        owner.commit = Fixture.commit.__get__(owner)
        Fixture.holding(owner,10)
        Fixture.save_global(owner)
        targets = self.api("inventory")["targets"]
        self.assertEqual([t["kind"] for t in targets],["position","position"])
        for t in targets:
            self.bind(t["id"],self.a)
        preview = self.pause_all(self.impact())
        self.apply(preview)
        self.provider = SinaTencentProvider(quote_reader=lambda *args:[])
        Checks.restart(self)
        self.assertEqual(self.api("result",session_id="web",confirmation=preview["confirmation"])["status"],"committed")
        self.core.tick()
        owner.inv=self.core.investment
        Fixture.holding(owner,12)
        self.core.tick()
        new = self.api("inventory")["targets"]
        self.assertEqual([t["id"] for t in new],[t["id"] for t in targets])
        self.assertTrue(all(t["state"]=="paused" and t["status"]=="waiting_for_binding" for t in new))
        self.assertFalse(self.core.sources.discover()["checked"])

    def test_racing_reverse_reference_never_leaves_dangling_job(self):
        from threading import Barrier
        from concurrent.futures import ThreadPoolExecutor
        from huohuo.data_plane.agreements import command
        mid = self.create()
        bind = self.bind(mid,self.a,commit=False)
        remove = self.remove(self.impact(),[])
        barrier = Barrier(2)
        def submit(preview):
            barrier.wait(3)
            try:
                return command(self.registry,"owner",dict(action="commit",session_id="web",
                                                          confirmation=preview["confirmation"]))["operation"]
            except Conflict:
                return "conflict"
            finally:
                self.store.close_current_connection()
        with ThreadPoolExecutor(2) as pool:
            outcomes = list(pool.map(submit,(bind,remove)))
        self.assertEqual(outcomes.count("conflict"),1,outcomes)
        if "remove" in outcomes:
            self.assertEqual(self.target(mid)["status"],"waiting_for_binding")
            with self.assertRaises(Invalid):
                self.catalog.get("owner",self.a)
        else:
            self.assertEqual(self.target(mid)["status"],"ready")
            self.assertEqual(len(self.impact()["items"]),1)

    def test_remove_inflight_direct_request_discards_response_and_adoption(self):
        from huohuo.data_plane import DataRequest, SinaTencentProvider, ProviderUnavailableError
        seen=[]
        def reader(codes,indices):
            view=self.impact()
            self.assertEqual(view["counts"]["once"],1)
            (once,)=view["items"]
            self.assertEqual(once["allowed"],["cancel"])
            seen.append(self.apply(self.remove(view,[self.choice(once,"cancel")])))
            return [dict(code=c,price=12,source="sina") for c in codes]
        self.registry.register(SinaTencentProvider(quote_reader=reader))
        gateway=self.store.source_gateway
        request=DataRequest("quote_snapshot","600519",principal="owner",connection_ids=(self.a,))
        with self.assertRaises(ProviderUnavailableError):
            gateway.fetch(request)
        self.assertEqual(len(seen),1)
        self.assertTrue(seen[0]["removed"])
        self.assertFalse(self.catalog.running("owner",self.a))
        self.assertFalse(self.store._connect().execute(
            "SELECT 1 FROM data_source_attempts WHERE connection_id=? AND status='adopted'",(self.a,)).fetchone())
