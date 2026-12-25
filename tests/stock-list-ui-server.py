"""Isolated DSH replay, with synthetic catalogs and the real confirmation and ledger services."""
import json
import sys
import threading
from datetime import datetime, timedelta
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from huohuo import server as api
from huohuo.data_plane import CninfoProvider
from source_fixtures import listed_directory
from test_issuer_research import index
from test_listed_disclosures import notice
from test_listed_prices import rule


config = json.loads(Path(sys.argv[1]).read_text())
assert config['provider']=='huohuo-test' and config['host']=='127.0.0.1'
root = Path(config["database"]).parent


def trace(kind, symbol):
    with (root / "listed-samples.jsonl").open("a") as out:
        out.write(json.dumps([kind,symbol]) + "\n")


def issuers(url, *args, **kwargs):
    trace("issuer","HKEX" if "hke_stock" in url else "CN")
    return index(url)


def disclosure(arg):
    code = arg["kwargs"]["symbol"]
    trace("announcement",code)
    day=(datetime.now(ZoneInfo("Asia/Shanghai"))-timedelta(days=1)).strftime("%Y-%m-%d 10:00:00")
    return {"records":[notice(code,"配售H股公告" if code in ("002594","01211") else "测试公告",code,day)]}


with ExitStack() as stack:
    stack.enter_context(patch("requests.sessions.Session.send",side_effect=AssertionError("unexpected external call")))
    extra = [("sh", "600519", "贵州茅台", "GP-A")] if "--composable" in sys.argv else []
    listed_directory(stack, extra=extra, trace=trace)
    stack.enter_context(patch('huohuo.data_plane.providers.issuer_directory._read', side_effect=issuers))
    stack.enter_context(patch('huohuo.data_plane.providers.issuer_directory.domestic_listing',
                              return_value={"exchange":"SZSE","name":"比亚迪","code":"002594"}))
    service = stack.enter_context(api.Service(config))
    registry=service.data_plane_registry
    registry.register(CninfoProvider(caller=disclosure))
    catalog=registry.connections
    first=root/"listed.seeded"
    if not first.exists():
        for cid,caps in (("cninfo",("announcements","issuer_directory")),("directory",("security_directory",))):
            current=catalog.get(config["principal"],cid)
            rules=[rule(m,c) for c in caps for m in ("CN","HKEX","BSE")
                   if not (m=="BSE" and c=="issuer_directory")]
            catalog.command(config["principal"],dict(action="update",connection_id=cid,
                request_id="listed-"+cid,expected_revision=current.revision,scope={"rules":rules}))
        first.touch()
    if "--composable" in sys.argv:
        from composable_fixture import assemble
        assemble(service,root,stack)
    if "--lifecycle" in sys.argv:
        from lifecycle_fixture import assemble
        from huohuo.research_entities.security_search import identity_context
        with identity_context(service.data_plane_gateway, config["principal"]):
            assemble(service,root,stack)
        if "--missing-filings" in sys.argv:
            # Simulate a missing receipt on read. Keep the original database untouched.
            from huohuo.contracts import Invalid
            assert (root/"filings.completed").is_file()
            ledger = service.data_plane_gateway.ledger
            original = ledger.check
            def without_documents(principal, kind, *args, **kwargs):
                if kind=="attempt":
                    raise Invalid("合成验收，未找到该份原始资料")
                return original(principal,kind,*args,**kwargs)
            stack.enter_context(patch.object(ledger,"check",side_effect=without_documents))
    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()
    threading.Thread(target=lifetime,daemon=True).start()
    print('ready',flush=True)
    service.serve_forever(poll_interval=.1)
