"""Audience checks must agree between a detail, its history and secondary views."""
from time import time

from test_agreed_execution import CheckFixture
from test_source_agreements import RIGHTS
import test_position_risk_inheritance as positions

CHAT = {"X-Huohuo-Chat-Session":"risk-check"}
LOCAL_ONLY = {"rights":{**RIGHTS,"model":"deny","session":"deny","local":"allow"}}


class AudienceTests(CheckFixture):
    def test_details_summaries_lists_and_history_use_the_actual_audience(self):
        self.update(self.a,scope=LOCAL_ONLY)
        mid = self.create()
        self.bind(mid,self.a)
        self.discover(95.72)
        self.complete(self.claim())
        paths = ["/mandates","/mandates/summaries","/mandates/"+mid,"/mandates/"+mid+"/summary"]
        paths.extend("/mandates/"+mid+"/history/"+section
                     for section in ("research","activity","notifications","evidence"))
        for path in paths:
            with self.subTest(path=path):
                code, data = self.call(path)
                self.assertEqual(code,200,data)
                self.assertIn("95.72",str(data))
                code, data = self.call(path,headers=CHAT)
                self.assertEqual(code,200,data)
                self.assertNotIn("95.72",str(data))
        self.assertFalse(self.db.execute("SELECT 1 FROM data_source_uses WHERE kind='context'").fetchone())
        self.update(self.a,enabled=False)
        for path in paths:
            self.assertNotIn("95.72",str(self.call(path)[1]),path)

    def trigger(self, scope):
        self.update(self.a,scope=scope)
        inv = positions.PositionRiskInheritanceTest()
        inv.inv = self.core.investment
        inv.holding(85)
        inv.save_global()
        mid = self.core.position_risk.view("owner")["plans"][0]["targets"]["take_profit"]["mandate_id"]
        self.bind(mid,self.a)
        self.discover(97.43)
        job = self.claim()
        code, result = self.call("/worker/attempts/"+job["attempt_id"]+"/program-run",{},"worker-secret",
                                 {"X-Attempt-Token":job["lease_token"]})
        self.assertEqual(code,200,result)
        self.core.tick()
        return mid

    def risk(self, headers=None):
        code, result = self.call("/personalization/risk",{},headers=headers)
        self.assertEqual(code,200,result)
        return result

    def test_position_trigger_cannot_leak_through_personal_risk(self):
        self.trigger(LOCAL_ONLY)
        self.assertIn("97.43",str(self.risk()))
        self.assertNotIn("97.43",str(self.risk(CHAT)))
        self.update(self.a,enabled=False)
        self.assertNotIn("97.43",str(self.risk()))
        self.assertNotIn("97.43",str(self.risk(CHAT)))

    def test_recipient_or_time_limited_source_cannot_enter_restorable_chat(self):
        self.trigger({"rights":RIGHTS,"expires_at":int(time())+86400})
        self.assertIn("97.43",str(self.risk()))
        self.assertNotIn("97.43",str(self.risk(CHAT)))

    def test_permitted_alert_registers_the_execution_and_missing_proof_hides_it(self):
        self.trigger({"rights":{**RIGHTS,"local":"allow"}})
        self.assertIn("97.43",str(self.risk(CHAT)))
        self.assertTrue(self.db.execute("SELECT 1 FROM data_source_uses WHERE kind='context' "
                                        "AND session='risk-check' AND connection_id=?",(self.a,)).fetchone())
        self.db.execute("DELETE FROM data_source_job_bindings")
        self.assertNotIn("97.43",str(self.risk()))
        self.assertNotIn("97.43",str(self.risk(CHAT)))
