"""One isolated product workspace, synthetic data and real user commands/receipts."""
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from huohuo.data_plane.agreements import command
from delivery_fixture import install
from source_fixtures import calendar
from test_source_gateway import Synthetic, bar
from test_source_agreements import RIGHTS


def replay_filings(service, root):
    """On a dedicated replay, process only the mandate the user created and bound."""
    from huohuo.data_plane import CninfoProvider
    from huohuo.data_plane.agreement_targets import mandates
    from huohuo.data_plane.tasks import collect_attempt
    from test_listed_disclosures import notice

    registry = service.data_plane_registry
    owner = service.config["principal"]
    active = [m for m in mandates(registry,owner) if m.current and m.state=="tracking"]
    if not any(m.scope.get("operation")=="announcements" for m in active):
        return
    [target] = active
    core = service.mandates
    repo = service.repo
    marker = root/"filings.started"
    if marker.exists():
        return
    # A restart never repeats a failed or successful replay.
    marker.touch(exist_ok=False)
    day = (datetime.now(timezone(timedelta(hours=8)))-timedelta(days=1)).date()
    rows = []
    def publish(number, title, hour):
        item = notice("688775",title,number,f"{day} {hour}:00:00")
        item["公告链接"] += "&orgId=synthetic"
        if number=="2":
            item["corrects_announcement_id"] = "1"
        rows.append(item)

    def disclosure(request):
        assert request["kwargs"]["symbol"]=="688775"
        return {"records":list(rows)}

    def complete(summary, baseline):
        core.tick()
        job = repo.claim("controlled-filings")
        assert job and job["scope"]==target.scope
        assert ("baseline_review" in job["question"])==baseline
        aid, token = job["attempt_id"], job["lease_token"]
        result = collect_attempt(service,repo.active(aid,token),aid,token)
        refs = [result["evidence_id"]]
        body = dict(status="succeeded",execution_id=job["execution_id"],scope=target.scope,
                    summary=summary,evidence_ids=refs)
        if not baseline:
            assert rows[0]["公告标题"] in job["question"]
            body["judgements"] = {"公司发布更正公告":{
                "judgement":"met","confidence":1.0,"reason":summary,"evidence_refs":refs}}
        repo.finish(aid,token,body)
        core.tick()

    registry.register(CninfoProvider(caller=disclosure))
    publish("1","合成披露事项公告","10")
    complete("初次核对，保存一条公告作为比较依据。",True)
    publish("2","合成披露事项更正公告","15")
    assert core.sources.discover()["changed"]
    complete("新公告标题标明更正，未核对正文。",False)
    assert not repo.claim("controlled-filings")
    (root/"filings.completed").touch(exist_ok=False)


def assemble(service, root, stack):
    install(service,stack)
    registry = service.data_plane_registry
    owner = service.config["principal"]
    core = service.mandates
    strategies = service.strategies
    day = strategies.today()
    service.data_plane_gateway.completed_cutoff = lambda: day.isoformat()
    days = [(day-timedelta(days=n)).isoformat() for n in range(1300,-1,-1)]

    def prices(req, config):
        assert req.symbol=="688775"
        cid, = req.connection_ids
        with (root/"windows.tsv").open("a") as f:
            print(cid,req.start_date,req.end_date,len(req.expected_sessions),sep="\t",file=f)
        return [bar(d,20+days.index(d)/100) for d in req.expected_sessions]

    calendar(registry,days,owner,grant_default=False)
    Synthetic(registry,read=prices)
    marker = root/"lifecycle.seeded"
    if marker.exists():
        replay_filings(service,root)
        # The controlled host has no periodic worker. Consume the already queued
        # command once, through the normal claim and completion path.
        result = strategies.background_tick(owner)
        assert result.get("status")=="idle" or result["run"]["status"]=="completed", result.get("status")
        return

    def account(name, adapter):
        return registry.connections.command(owner,dict(action="add",request_id=uuid4().hex,adapter_id=adapter,
            name=name,enabled=True,scope={"rights":RIGHTS}))["connection_id"]

    first = account("日线甲","baostock")
    account("日线乙","baostock")
    account("合成披露","cninfo")
    dates = account("模拟日历","sina_tencent")
    account("聊天账户","sina_tencent")
    session = uuid4().hex
    scope = dict(entity_id="SEC:CN:A:688775",exchange="SSE",operation="market_quote")
    resolution = core.entities.resolve(owner,session,"查看影石创新的行情",["影石创新"])
    [subject] = resolution["discussion_subjects"]
    assert scope["entity_id"] in [x["entity_id"] for x in subject["candidates"]],subject
    choice = core.entities.confirm(owner,session,resolution["snapshot_id"],resolution["version"],
                                    {subject["subject_id"]:scope["entity_id"]},"synthetic")
    core.create(owner,dict(request_key=uuid4().hex,scope=scope,goal="合成到价提醒",contact_note="仅应用内",
        session_id=session,confirmation_id=choice["confirmations"][0]["confirmation_id"],
        contact_rule={"mode":"condition","condition":{"type":"numeric","metric":"price",
                                                     "operator":">","threshold":100}}))

    def action(operation, **payload):
        rid = uuid4().hex
        prepared = strategies.prepare(owner,session,dict(request_key=rid,action=operation,payload=payload))
        return strategies.commit(owner,session,dict(request_key=rid,preview_id=prepared["preview_id"]))
    strategy = action("create",name="换源演练",kind="momentum",params={"n":10},direction="利好",
                      securities=[dict(code="688775",name="影石创新")],rationale="合成回测")["strategy"]
    key = "strategy/"+strategy["id"]
    tasks = command(registry,owner,{"action":"inventory"})["targets"]
    target = next(t for t in tasks if t["key"]==key)
    bindings = []
    for need in target["needs"]:
        if not need["required"]:
            continue
        cid = first if need["capability"]=="daily_ohlcv" else dates
        choice = next(o for o in need["options"] if o["connection_id"]==cid and o["available"])
        bindings.append({"key":need["key"],"primary":{k:choice[k] for k in ("connection_id","upstream","revision")}})
    change = command(registry,owner,dict(action="preview",operation="bind",session_id=session,
                                      target=key,version=target["version"],bindings=bindings))
    command(registry,owner,dict(action="commit",session_id=session,confirmation=change["confirmation"]))
    tested = action("backtest",strategy_id=strategy["id"],revision=strategy["revision"],
                    start_date=days[-181],end_date=days[-1])
    assert tested["run"]["status"]=="completed", tested["run"].get("error")
    marker.touch(exist_ok=False)
