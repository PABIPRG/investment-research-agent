"""The low quote and the subsequent price have independent source agreements."""
from unittest.mock import patch

from test_agreed_execution import CheckFixture
from test_source_agreements import RIGHTS
from test_source_removal import Removal

CHAT = {"X-Huohuo-Chat-Session":"sample"}


class WatchTests(Removal, CheckFixture):
    def arm(self):
        e = self.core.entities
        snap = e.resolve("owner","sample","600519行情")
        confirmed = e.confirm("owner","sample",snap["snapshot_id"],snap["version"],
            {snap["mentions"][0]["mention_id"]:"SEC:CN:A:600519"},"synthetic")
        self.create_body = dict(request_key="low-synthetic",session_id="sample",
            confirmation_id=confirmed["confirmations"][0]["confirmation_id"],ticker="600519",buy_below=98)
        code, out = self.call("/t-trade/create",self.create_body)
        self.assertEqual(code,201,out)
        self.mid = out["mandate"]["mandate_id"]
        self.bind(self.mid,self.a)
        self.discover(95.73)
        self.complete(self.claim())
        self.watch = self.db.execute("SELECT * FROM t_trade_watch WHERE source_mandate_id=?",(self.mid,)).fetchone()
        self.child = self.watch["mandate_id"]

    def read(self, mid, headers=None):
        status, data = self.call("/mandates/"+mid,headers=headers)
        self.assertEqual(status,200,data)
        return data

    def notices(self, mid):
        return [n for n in self.core.notifications.list("owner")["items"] if n["mandate_id"]==mid]

    def rise(self):
        self.discover(101.15)
        for _ in range(4):
            if not self.discover().get("checked"):
                break
        for _ in range(4):
            job = self.claim()
            if not job:
                break
            self.complete(job)

    def test_waiting_for_binding_is_not_an_active_observation(self):
        self.arm()
        self.assertEqual(self.target(self.child)["status"],"waiting_for_binding")
        self.assertTrue(self.target(self.child)["detail"]["requires_low_quote"])
        self.assertIn("单独确认",self.read(self.mid)["revision"]["goal"])
        message = self.notices(self.mid)[0]["message_body"]
        self.assertNotIn("再提醒一次做T",message)
        self.assertIn("资料源",message)
        for row in [self.read(self.mid)["t_trade"]["watches"][0], self.read(self.child)["t_trade"]["watch"]]:
            self.assertEqual(row["status"],"waiting_for_binding")
            self.assertIn("资料源",row["detail"])
        self.bind(self.child,self.b)
        self.assertEqual(self.read(self.mid)["t_trade"]["watches"][0]["status"],"armed")

    def test_saving_an_unchanged_connection_keeps_the_original_watch(self):
        self.arm()
        self.bind(self.child,self.b)
        a=self.catalog.get("owner",self.a)
        self.update(self.a,name=a.meta.display_name,priority=a.priority)
        self.assertEqual(self.read(self.mid)["t_trade"]["watches"][0]["reference_price"],95.73)
        self.assertEqual(self.target(self.child)["status"],"ready")
        self.rise()
        self.assertEqual(len(self.notices(self.child)),1)

    def test_disabling_or_rebinding_parent_cannot_keep_using_low_quote(self):
        self.arm()
        self.bind(self.child,self.b)
        self.update(self.a,enabled=False)
        self.assertEqual(self.target(self.child)["status"],"blocked")
        self.assertFalse(self.read(self.child)["monitoring"]["enabled"])
        self.assertNotIn("95.73",str(self.read(self.mid)))
        self.assertNotIn("98.6019",str(self.read(self.child)))
        self.assertNotIn("95.73",str(self.api("inventory")))
        self.calls.clear()
        self.rise()
        self.assertNotIn(self.b,self.calls)
        self.assertFalse(self.notices(self.child))
        self.bind(self.mid,self.b)
        self.update(self.a,enabled=True)
        self.assertNotEqual(self.read(self.mid)["t_trade"]["watches"][0]["status"],"armed")
        self.rise()
        self.assertFalse(self.notices(self.child))

    def test_removing_parent_source_requires_ending_the_existing_observation(self):
        self.arm()
        self.bind(self.child,self.b)
        plan = self.impact()
        by_id = {row["id"]:row for row in plan["items"]}
        self.assertEqual(set(by_id),{self.mid,self.child})
        low, watch = by_id[self.mid],by_id[self.child]
        self.assertEqual(watch["allowed"],["end"])
        self.assertEqual(watch["references"][0]["role"],"reference")
        choice = self.choice(low,"rebind",self.selection(self.target(self.mid),self.b))
        self.api("preview",400,session_id="web",operation="remove",connection_id=self.a,
            expected_revision=plan["revision"],impact_version=plan["version"],choices=[choice])
        self.apply(self.remove(plan,[choice,self.choice(watch,"end")]))
        self.assertEqual(self.read(self.child)["mandate"]["status"],"ended")
        self.assertEqual(self.read(self.mid)["t_trade"]["watches"][0]["status"],"cancelled")
        self.rise()
        self.assertFalse(self.notices(self.child))

    def test_two_valid_sources_allow_a_new_price_and_both_proofs_are_kept(self):
        self.arm()
        self.bind(self.child,self.b)
        self.rise()
        rows = self.notices(self.child)
        self.assertEqual(len(rows),1)
        self.assertIn("95.73",rows[0]["message_body"])
        self.assertIn("101.15",rows[0]["message_body"])
        sources = self.store.source_gateway.ledger.rows("owner","decision",rows[0]["decision_id"])
        self.assertEqual({s["connection_id"] for s in sources},{self.a,self.b})
        self.update(self.a,enabled=False)
        for mid in [self.mid,self.child]:
            self.assertNotIn("95.73",str(self.read(mid)))
            self.assertNotIn("98.6019",str(self.read(mid)))
        self.assertNotIn("95.73",str(self.core.notifications.list("owner")))

    def test_reference_change_during_child_quote_cancels_before_adoption(self):
        self.arm()
        self.bind(self.child,self.b)
        def revoke(request):
            if request.connection_ids[0]==self.b:
                self.before_reply=None
                self.update(self.a,enabled=False)
                self.update(self.a,enabled=True)
        self.before_reply=revoke
        self.calls.clear()
        for i in range(3):
            check=self.discover(None if i else 101.15)
            if self.b in self.calls:
                break
        self.assertIn(self.b,self.calls)
        self.assertEqual(check["status"],"cancelled")
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM source_heads").fetchone()[0],1)
        self.assertFalse(self.db.execute("SELECT 1 FROM research_jobs WHERE mandate_id=?",(self.child,)).fetchone())
        self.assertFalse(self.notices(self.child))

    def test_original_source_can_cancel_an_already_queued_message(self):
        self.arm()
        self.bind(self.child,self.b)
        with patch.object(self.core.notifications,"tick"):
            self.rise()
        def state():
            return self.db.execute("SELECT status FROM notification_queue WHERE mandate_id=?",(self.child,)).fetchone()[0]
        self.assertEqual(state(),"queued")
        self.update(self.a,enabled=False)
        self.core.notifications.tick()
        self.assertEqual(state(),"cancelled")
        self.assertNotIn("95.73",str(self.core.notifications.list("owner")))

    def test_wrong_reference_cannot_run_or_be_used_to_bind(self):
        self.arm()
        self.db.execute("UPDATE t_trade_watch SET reference_price=95.15,target_price=98.0045 WHERE mandate_id=?",
                        (self.child,))
        self.assertEqual(self.target(self.child)["status"],"blocked")
        self.assertIsNone(self.read(self.mid)["t_trade"]["watches"][0]["reference_price"])

    def test_disabled_child_does_not_claim_parent_reference_is_invalid(self):
        self.arm()
        self.bind(self.child,self.b)
        self.update(self.b,enabled=False)
        watch=self.read(self.mid)["t_trade"]["watches"][0]
        self.assertEqual(watch["status"],"blocked")
        self.assertEqual(watch["reference_price"],95.73)
        self.assertIn("后续报价",watch["detail"])

    def test_chat_cannot_read_local_only_reference_from_other_views_or_receipt(self):
        self.update(self.a,scope={"rights":{**RIGHTS,"model":"deny","session":"deny","local":"allow"}})
        self.arm()
        self.assertIn("95.73",str(self.read(self.mid)))
        for mid in (self.mid,self.child):
            for suffix in ("","/summary"):
                code, result = self.call("/mandates/"+mid+suffix,headers=CHAT)
                self.assertEqual(code,200)
                for price in ("95.73","98.6019","98.60"):
                    self.assertNotIn(price,str(result))
        self.assertNotIn("95.73",str(self.call("/t-trade/create",self.create_body,headers=CHAT)))
        body = dict(watch_id=self.watch["watch_id"],request_key="cancel-test")
        for _ in range(2):
            status, data = self.call("/t-trade/cancel",body,headers=CHAT)
            self.assertEqual(status,200,data)
            self.assertNotIn("95.73",str(data))
            self.assertEqual(data["status"],"cancelled")
