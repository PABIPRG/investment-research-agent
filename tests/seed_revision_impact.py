"""Create sealed reports and a legacy use, only in the --revision-impact smoke instance."""
from unittest.mock import patch

from huohuo.data_plane import AkShareProvider, DataGateway, DataRequest
from source_fixtures import grant
from test_source_delivery import RIGHTS, SourceDeliveryTests
from test_source_gateway import Synthetic, bar, daily


def seed_history(service, owner):
    registry = service.data_plane_registry
    grant(registry, "baostock", owner, rights=(*RIGHTS, "retain", "raw_export"))
    gateway = DataGateway(registry)
    provider = Synthetic(registry)
    ledger = gateway.ledger
    request = daily(principal=owner, connection_ids=("baostock",))
    bodies = {}

    def use(session, key, role, fields, volume=1000, legacy=False):
        provider.read = lambda q, _: [dict(bar(day), volume=volume) for day in q.expected_sessions]
        reply = gateway.fetch(request)
        source = reply.provenance
        body = bodies[key] = {"status":"ok", "data":{"rows":reply.records}}
        with registry.store.transaction():
            if legacy:
                source = {k:v for k,v in source.items() if k not in ("market_fields","sessions")}
                ledger.adopt(owner,source)
            ledger.bind(owner, session, "tool", key, [source], body, role=role, fields=fields)

    use("price", "close-only", "value", ("close",))
    use("screen", "volume-first", "filter", ("volume",))
    use("screen", "daily-close", "value", ("close",))
    with patch.object(service.deliverables, "evidence", lambda p,s,key:bodies[key]):
        for session,key,title in [("price","close-only","只看收盘价"),("screen","daily-close","资料筛选日报")]:
            service.deliverables.create(owner,session,key,dict(SourceDeliveryTests.spec(),title=title))
    use("later", "volume-next", "filter", ("volume",), volume=2000)
    use("legacy", "legacy-use", "calculation", (), legacy=True)

    registry.register(AkShareProvider(caller=lambda _:{"records":[dict(date="2025-01-02",close=350)]}))
    account = registry.connections.get(owner,"akshare")
    registry.connections.command(owner,dict(action="update",request_id="grant-hk-quote",
        connection_id="akshare",expected_revision=account.revision,
        scope={"rules":[dict(market="HKEX",capability="hk_quote",rights=RIGHTS)]}))
    hk = gateway.fetch(DataRequest("hk_quote",principal=owner,market="HKEX",symbol="00700",upstream="sina",
        params={"function":"stock_hk_daily","kwargs":{"symbol":"00700"}}))
    body = {"status":"ok","data":{"records":hk.records}}
    with registry.store.transaction():
        ledger.bind(owner,"hk","tool","hk-history",[hk.provenance],body,fields=("close",),formula="market.history")
    with patch.object(service.deliverables,"evidence",lambda p,s,key:body):
        service.deliverables.create(owner,"hk","hk-report",dict(SourceDeliveryTests.spec(),title="港股收盘复核"))
