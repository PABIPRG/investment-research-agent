"""Isolated loopback product. Only the provider transport and quotes are synthetic."""
import json
import os
import sys
import threading
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo
from pathlib import Path
from unittest.mock import patch

from huohuo.server import Service
from huohuo.market.quotes import exchange_metadata
from huohuo.data_plane import SinaTencentProvider

config = json.loads(Path(sys.argv[1]).read_text())
assert config["host"] == "127.0.0.1" and config["provider"] == "huohuo-test"
root = Path(config["database"]).parent
owner = config["principal"]


def quotes(codes, indices):
    with (root / "samples.jsonl").open("a") as out:
        out.write(json.dumps({"source":"sina","codes":codes}) + "\n")
    stamp = datetime.now(timezone.utc).isoformat()
    return [{**exchange_metadata(code, "SSE"),"code":code,"source":"sina","name":"受控样本",
             "price":10.0,"previous_close":8,"as_of":stamp,"observed_at":stamp,
             "units":{"price":"CNY/share","previous_close":"CNY/share"},
             "internal":"PRIVATE-RESPONSE-NOT-FOR-BROWSER"} for code in codes]


with Service(config) as service, patch("requests.sessions.Session.send", side_effect=AssertionError("external access")):
    registry = service.data_plane_registry
    if "--feedback" in sys.argv:
        def capture_email(job):
            assert job["destination"] == "fixture@example.invalid"
            with (root / "emails.jsonl").open("a") as out:
                out.write(json.dumps({"title": job["title"], "body": job["content"]}) + "\n")
            return "accepted", "受控邮箱已接收"
        service.mandates.notifications.adapters["email"] = SimpleNamespace(send=capture_email)
        (root / "emails.jsonl").touch(exist_ok=False)

    def calendar():
        today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
        return SimpleNamespace(refresh=lambda: {"trading_days":[
            (today + timedelta(days=i)).isoformat() for i in (-1,0,1)]})
    registry.register(SinaTencentProvider(quote_reader=quotes, calendar_factory=calendar))
    provider = registry.get_provider("tushare_pro")

    def rejected(*a, **kw):
        with (root / "samples.jsonl").open("a") as out:
            out.write(json.dumps({"source":"tushare"}) + "\n")
        raise RuntimeError("PRIVATE-SUPPLIER-FAILURE")

    provider._transport = rejected
    agreements = "--agreements" in sys.argv
    watch = "--watch-sources" in sys.argv
    if watch:
        # This fixture starts from a confirmed low quote at any local test hour.
        session = patch("huohuo.research_partner.source_adapters.quote_session_date",
                        side_effect=lambda t: datetime.fromtimestamp(t,ZoneInfo("Asia/Shanghai")).date())
        session.start()
    seeded = root / ("watch.seeded" if watch else "agreements.seeded")
    first = not seeded.exists() if agreements or watch else not service.investment.read(owner)["version"]
    if first and not agreements:
        preview = service.investment.preview(owner,{"command":"trade","payload":{
            "request_id":"fixture-trade","ticker":"600519","side":"buy","quantity":10,"price":7,
            "traded_at":"2025-01-02T10:00:00Z","affects_holdings":True}})
        service.investment.commit(owner,{"preview_id":preview["preview_id"],"request_key":preview["preview_id"]})
    if first:
        core = service.mandates
        core.entities.directory = lambda: {"status":"ok","rows":[{"code":"600519","name":"贵州茅台"}],
                                           "source":{"provider":"synthetic"}}
        scope = {"entity_id":"SEC:CN:A:600519","exchange":"SSE","operation":"market_quote"}
        resolved = core.entities.resolve(owner,"fixture","600519行情")
        confirmed = core.entities.confirm(owner,"fixture",resolved["snapshot_id"],resolved["version"],
                                          {resolved["mentions"][0]["mention_id"]:scope["entity_id"]},"synthetic")
        core.create(owner,{"request_key":"fixture-price","scope":scope,"goal":"合成到价提醒","contact_note":"仅应用内",
                           "session_id":"fixture","confirmation_id":confirmed["confirmations"][0]["confirmation_id"],
                           "contact_rule":{"mode":"condition","condition":{"type":"numeric","metric":"price",
                                          "operator":">","threshold":100}}})

        if "--revision-impact" in sys.argv:
            from seed_revision_impact import seed_history
            seed_history(service, owner)
        if agreements or watch:
            from seed_source_agreements import seed, seed_onboarding
            from huohuo.research_entities.security_search import identity_context
            with identity_context(service.data_plane_gateway, owner):
                if os.environ.get("HUOHUO_SOURCE_ONBOARDING") == "1":
                    seed_onboarding(service)
                else:
                    seed(service,watch_receipt=confirmed["confirmations"][0]["confirmation_id"] if watch else None,
                         accounts_only="--feedback" in sys.argv)
            seeded.touch(exist_ok=False)

    def shutdown():
        sys.stdin.buffer.read()
        service.shutdown()
    threading.Thread(target=shutdown,daemon=True).start()
    print("ready",flush=True)
    service.serve_forever(poll_interval=.1)
