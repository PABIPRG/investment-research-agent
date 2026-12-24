"""Versioned, user-approved routes on the real local business services."""
import unittest
from uuid import uuid4

import test_api as fixtures
from test_market_integration import SCOPE

PATH = "/data-plane/agreements"
RIGHTS = {k: "allow" for k in ("scheduled", "notify", "model", "session", "derived", "evidence",
                                "compute", "retain", "backtest", "batch")}


class Agreements(unittest.TestCase):
    tearDown = fixtures.ApiTests.tearDown
    call = fixtures.ApiTests.call

    def setUp(self):
        fixtures.ApiTests.setUp(self)
        self.core = self.service.mandates
        self.store = self.core.store
        self.registry = self.service.data_plane_registry
        self.catalog = self.registry.connections
        self.core.entities.directory = lambda: {"status":"ok", "rows":[{"code":"600519","name":"贵州茅台"}],
                                                "source":{"provider":"synthetic"}}
        self.a = self.account("主账户")
        self.b = self.account("备用账户")

    def account(self, name, adapter="sina_tencent", rights=RIGHTS):
        return self.command("add", adapter_id=adapter, name=name, enabled=True,
                            scope={"rights":rights})["connection_id"]

    def command(self, action, **fields):
        return self.catalog.command("owner", dict(action=action, request_id=uuid4().hex, **fields))

    def update(self, cid, **fields):
        return self.command("update", connection_id=cid, expected_revision=self.catalog.get("owner",cid).revision, **fields)

    def create(self, name="到价时提醒", scope=SCOPE, *, rule=None):
        session = uuid4().hex
        resolved = self.core.entities.resolve("owner", session, "600519行情")
        confirmation = self.core.entities.confirm("owner", session, resolved["snapshot_id"], resolved["version"],
            {resolved["mentions"][0]["mention_id"]:scope["entity_id"]}, "synthetic")
        return self.core.create("owner", {"request_key":uuid4().hex, "scope":scope, "goal":name,
            "contact_note":"仅应用内", "session_id":session,
            "confirmation_id":confirmation["confirmations"][0]["confirmation_id"],
            "contact_rule":rule or {"mode":"condition", "condition":{"type":"numeric","metric":"price",
                                                           "operator":"<","threshold":98}}})["mandate"]["mandate_id"]

    def api(self, action, status=200, **data):
        code, body = self.call(PATH, dict(action=action, **data))
        self.assertEqual(code, status, body)
        return body

    def target(self, mid):
        return next(t for t in self.api("inventory")["targets"] if t["id"] == mid)

    def selection(self, target, primary, backup=None):
        def choose(need, cid):
            option = next(o for o in need["options"] if o["connection_id"] == cid)
            return {k:option[k] for k in ("connection_id","upstream","revision")}
        return [{"key":need["key"], "primary":choose(need, primary),
                 **({"backup":choose(need, backup), "fallback_on":["timeout"]} if backup else {})}
                for need in target["needs"] if need["required"]]

    def preview(self, operation, **data):
        return self.api("preview", session_id="web", operation=operation, **data)

    def apply(self, preview, status=200, session="web"):
        return self.api("commit", status, session_id=session, confirmation=preview["confirmation"])

    def bind(self, mid, primary, backup=None, commit=True):
        t = self.target(mid)
        preview = self.preview("bind", target=t["key"], version=t["version"],
                               bindings=self.selection(t, primary, backup))
        return self.apply(preview) if commit else preview


class AgreementTests(Agreements):
    def test_explicit_binding_scope_replay_and_projection(self):
        mid = self.create()
        self.assertEqual(self.target(mid)["status"], "waiting_for_binding")
        preview = self.bind(mid, self.a, self.b, commit=False)
        self.assertEqual(self.target(mid)["agreement_version"], 0)
        self.apply(preview, 409, "another-session")
        result = self.apply(preview)
        self.assertEqual(result, self.apply(preview))
        self.assertEqual(result, self.api("result", session_id="web", confirmation=preview["confirmation"]))
        self.assertEqual(self.call("/data-plane/providers")[1]["pending"]["mandates"], 0)
        view = self.core.get("owner", mid, summary=True)
        self.assertTrue(view["monitoring"]["enabled"])
        self.assertEqual(view["source_agreement"]["version"], 1)
        self.command("route", market="CN", capability="quote_snapshot", mode="only",
                     connections=[self.account("新的默认连接")], expected_revision=0)
        need = self.target(mid)["needs"][0]
        self.assertEqual(need["primary"]["connection_id"], self.a)
        self.assertEqual(need["backup"]["connection_id"], self.b)
        self.assertEqual(need["fallback_on"], ["timeout"])
        self.update(self.a, enabled=False)
        self.assertEqual(self.target(mid)["status"], "blocked")
        self.assertFalse(self.core.get("owner", mid)["monitoring"]["enabled"])
        self.update(self.a, enabled=True)
        self.assertEqual(self.target(mid)["status"], "ready")
        self.assertEqual(self.target(mid)["agreement_version"], 1)

    def test_invalid_or_expired_consent_never_binds(self):
        mid = self.create()
        t = self.target(mid)
        data = dict(target=t["key"], version=t["version"], session_id="web", operation="bind")
        self.api("preview", 400, **data, bindings=[])
        bindings = self.selection(t, self.a, self.b)
        bindings[0]["fallback_on"] = ["anything"]
        self.api("preview", 400, **data, bindings=bindings)
        bindings[0]["fallback_on"] = ["timeout"]
        bindings[0]["required"] = False
        self.api("preview", 400, **data, bindings=bindings)
        preview = self.bind(mid, self.a, self.b, commit=False)
        self.update(self.b, scope={"rights":{"scheduled":"deny"}})
        self.apply(preview, 409)
        self.assertEqual(self.target(mid)["agreement_version"], 0)
        preview = self.bind(mid, self.a, commit=False)
        self.bind(mid, self.a)
        self.apply(preview, 409)
        self.assertEqual(self.target(mid)["agreement_version"], 1)
