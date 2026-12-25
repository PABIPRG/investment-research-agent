"""Controlled product fixtures. Every binding goes through the product preview and commit."""
from uuid import uuid4

from huohuo.data_plane.agreements import command
from huohuo.strategies.storage import Documents
from source_fixtures import directory


def seed(service, *, watch_receipt=None, accounts_only=False):
    assert service.config["provider"] == "huohuo-test"
    registry = service.data_plane_registry
    owner = service.config["principal"]
    core = service.mandates
    directory(service)

    def account(name, adapter="sina_tencent"):
        rights = ("scheduled","notify","model","session","derived","evidence","compute","retain","backtest","batch")
        return registry.connections.command(owner,dict(action="add",request_id=uuid4().hex,adapter_id=adapter,
            name=name,enabled=True,scope={"rights":{k:"allow" for k in rights}}))["connection_id"]

    def bind(key, source, backup=None):
        tasks = command(registry,owner,{"action":"inventory"})["targets"]
        target = next(t for t in tasks if t["key"] == key)
        bindings = []
        for n in target["needs"]:
            if not n["required"]:
                continue

            def select(cid):
                option = next(o for o in n["options"] if o["connection_id"] == cid and o["available"])
                return {k:option[k] for k in ("connection_id","upstream","revision")}

            cid = daily if n["capability"] == "daily_ohlcv" else source
            bindings.append({"key":n["key"],"primary":select(cid),
                             **({"backup":select(backup),"fallback_on":["timeout"]} if backup else {})})
        p = command(registry,owner,dict(action="preview",session_id="fixture",operation="bind",
                                        target=key,version=target["version"],bindings=bindings))
        command(registry,owner,dict(action="commit",session_id="fixture",confirmation=p["confirmation"]))

    if watch_receipt:
        from huohuo.research_partner.price_execution import run
        low = account("低吸行情甲")
        account("观察行情乙")
        core.notifications.save(owner,dict(expected_revision=0,enabled=True,channels=["app"],
                                           timezone="Asia/Shanghai",quiet_hours=None))
        item = core.t_trade.create(owner,dict(request_key="low-quote",session_id="fixture",
            confirmation_id=watch_receipt,ticker="600519",buy_below=11))
        bind("mandate/"+item["mandate"]["mandate_id"],low)
        assert core.sources.discover()["status"]=="ok"
        core.tick()
        job = service.repo.claim("fixture-price")
        assert job and run(service,job["attempt_id"],job["lease_token"])["status"]=="succeeded"
        core.tick()
        assert core.get(owner,item["mandate"]["mandate_id"])["t_trade"]["watches"][0]["status"]=="waiting_for_binding"
        return

    a, b, chat = (account(name) for name in ("主用甲","备用乙","聊天账户"))
    if accounts_only:
        return
    daily = account("回测日线","baostock")

    for i in range(1,9):
        session = uuid4().hex
        scope = {"entity_id":"SEC:CN:A:600519","exchange":"SSE","operation":"market_quote"}
        r = core.entities.resolve(owner,session,"600519行情")
        confirmed = core.entities.confirm(owner,session,r["snapshot_id"],r["version"],
                                          {r["mentions"][0]["mention_id"]:scope["entity_id"]},"synthetic")
        m = core.create(owner,dict(request_key=uuid4().hex,scope=scope,goal=f"提醒 {i}",contact_note="仅应用内",
            session_id=session,confirmation_id=confirmed["confirmations"][0]["confirmation_id"],
            contact_rule={"mode":"condition","condition":{"type":"numeric","metric":"price",
                                                         "operator":">","threshold":100+i}}))
        bind("mandate/"+m["mandate"]["mandate_id"],a,b if i<=5 else None)

    for i, name in enumerate(("定期验证","合成模拟","单独核对的策略")):
        key = uuid4().hex
        prepared = service.strategies.prepare(owner,"fixture",dict(request_key=key,action="create",
            payload=dict(name=name,kind="momentum",params={"n":10+i},direction="利好",
                         securities=[dict(code="600519",name="贵州茅台")],rationale="合成回测")))
        created = service.strategies.commit(owner,"fixture",dict(request_key=key,preview_id=prepared["preview_id"]))
        sid = created["strategy"]["id"]
        bind("strategy/"+sid,chat if i==2 else a)
        if i==1:
            with core.store.transaction():
                Documents(core.store,owner).set("shadows","meta:"+sid,{"trajectory_id":"original"})
    impact = command(registry,owner,dict(action="impact",connection_id=a))
    assert len(impact["items"]) == 10 and impact["counts"]["switch"] == 5 and impact["counts"]["shadow"] == 1
