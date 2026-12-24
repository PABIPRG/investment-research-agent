"""Explicit test inputs for the real instance gateway. Never install in a product process."""
from huohuo.data_plane import DataResponse


def grant(registry, cid, principal="alice", *, rights=("model","session","evidence","compute","backtest","retain","derived")):
    account=registry.connections.get(principal,cid)
    registry.connections.command(principal,dict(action="update",request_id=f"fixture-{cid}-{account.revision}",
        connection_id=cid,expected_revision=account.revision,scope={"rights":{k:"allow" for k in rights}}))


def quotes(server, reader=None):
    from huohuo.data_plane import SinaTencentProvider
    registry=server.data_plane_registry
    def synthetic(codes,indices):
        return [{"source":"sina","code":code,"price":12.1,"previous_close":11,"currency":"CNY"} for code in codes]
    registry.register(SinaTencentProvider(quote_reader=reader or synthetic))
    grant(registry,"sina_tencent",server.config["principal"])


def calendar(registry, days, principal="alice", *, grant_default=True):
    class Calendar:
        meta=registry.get_meta("sina_tencent")
        def fetch(self,req,config):
            assert req.capability == "trading_calendar"
            return DataResponse("sina_tencent","L1",req.capability,[{"trade_date":d} for d in days])
    registry.register(Calendar())
    if grant_default:
        grant(registry,"sina_tencent",principal)


def plugin_calendar(service, loader, control):
    """Keep the real RuntimeCalendar, including its current scheduled-use check."""
    from huohuo.data_plane import SinaTencentProvider
    from huohuo.market.calendar import TradingCalendar, CalendarUnavailable
    from huohuo.market.quotes import exchange_metadata
    from huohuo.data_plane.tasks import RESEARCH

    def dates():
        if control().get("calendar_fail"):
            raise CalendarUnavailable("Synthetic calendar outage")
        return loader()

    def quotes(codes, indices=False):
        state = control()
        if state.get("source_fail"):
            raise RuntimeError("Synthetic source outage")
        return [{**exchange_metadata(code, "SSE" if code.startswith("6") else "SZSE"),
                 "source":"sina","code":code,"price":state.get("price",12.1),"previous_close":10}
                for code in codes]

    registry = service.data_plane_registry
    owner = service.config["principal"]
    registry.register(SinaTencentProvider(quote_reader=quotes, calendar_factory=lambda: TradingCalendar(loader=dates)))
    account = registry.connections.get(owner, "sina_tencent")
    if account.revision == 1:
        grant(registry,"sina_tencent",owner,rights=(*RESEARCH,"scheduled"))
    # A saved block must survive a restart without forcing a calendar request.
    # When the fixture is enabled, a failed refresh must still fail the test.
    if account.enabled and registry.connections.upstream_state(owner, account.profile, "sina")[0]:
        service.calendar.refresh(force=True)


def listed_directory(stack, *, extra=(), trace=None):
    """Use the same controlled listings in the source and installed-plugin browser suites."""
    from unittest.mock import patch
    from huohuo.research_entities import security_search as search
    from test_batch_stock_confirmation import MAINLAND, exchange_rows
    from test_stock_discovery import reply

    rows = [*MAINLAND, *extra]
    def suggestions(url, *, params, timeout, allow_redirects=False):
        assert url == search.SUGGEST_URL and not allow_redirects
        if trace:
            trace("suggestion", "called")
        key = params["q"]
        if key == "目录异常":
            raise TimeoutError
        return reply([row for row in rows if key == row[1] or key in row[2].casefold()])

    def listings(market):
        if trace:
            trace("listing",market)
        return exchange_rows(market)

    stack.enter_context(patch("requests.get", side_effect=suggestions))
    stack.enter_context(patch.object(search,"load_exchange_catalog",side_effect=listings))
    stack.enter_context(patch.object(search,"load_catalog",return_value=[
        {"code":code,"name":name} for _,code,name,_ in rows]))
    stack.enter_context(patch.object(search,"load_fund_catalog",return_value=[
        {"基金代码":"007000","基金简称":"测试基金"},{"基金代码":"012111","基金简称":"合成基金"}]))

def directory(server, stocks=None):
    """Seed public identity through the same capability checks as subsequent HTTP actions."""
    from unittest.mock import patch
    from huohuo.research_entities import security_search as search
    rows = stocks or [{"code":"600519","name":"贵州茅台"},{"code":"000001","name":"平安银行"}]
    with (patch.object(search,"suggest",return_value=[]),
          patch.object(search,"load_fund_catalog",return_value=[{"基金代码":"001028","基金简称":"合成基金"}]),
          patch.object(search,"load_catalog",return_value=rows)):
        for item in rows:
            result=search.search(item["code"],gateway=server.data_plane_gateway,principal=server.config["principal"])
            assert any(r["kind"]=="stock" and r["code"]==item["code"] for r in result["candidates"])
