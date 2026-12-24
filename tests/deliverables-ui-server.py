"""Real HTTP, scope checks, evidence, files and downloads. Only the reader and records are synthetic."""
import json
import sys
import threading
from pathlib import Path
from unittest.mock import patch

from contextlib import ExitStack
from huohuo.server import Service
from delivery_fixture import install, scan
from datetime import date, timedelta
from math import sin

config = json.loads(Path(sys.argv[1]).read_text())
assert config["host"] == "127.0.0.1" and config["provider"] == "huohuo-test"


def index_daily(function, kwargs):
    assert function == 'stock_zh_index_daily' and kwargs['symbol'] == 'sh000300'
    rows = []
    for i in range(92):
        day = date(2026, 7, 1) + timedelta(days=i)
        if day.weekday() < 5:
            close = round(4000 + 2*i + 58*sin(i/8) + 20*sin(i/2), 2)
            rows.append({'date':day.isoformat(), 'close':None if i == 42 else close, 'hidden':'PRIVATE-SUPPLIER-RESPONSE'})
    return rows[::-1]


def report_rows(params, *, upstream):
    result = scan(params,upstream=upstream)
    rows = result['data']['items']
    pairs = [(82,75),(78,66),(70,68),(74,63),(72,None),(61,56),(65,61),(62,52)]
    for i, (amount, received) in enumerate(pairs):
        if i >= len(rows):
            rows.append({'code':f'{i+1:06}', 'name':f'测试门店{i+1}'})
        rows[i].update(date=(date(2026,8,21)-timedelta(days=7*i)).isoformat(),
                       amount=amount, value=received, volume=19-i//2,
                       metric=('华东','华南','华北','西部','华中','北部','东南','东北')[i],
                       rate=(.08,-.03,0,None,None,None,None,None)[i])
    return result


with (ExitStack() as stack, Service(config) as service,
      patch("requests.sessions.Session.send", side_effect=AssertionError("unexpected external access"))):
    install(service,stack)
    stack.enter_context(patch("huohuo.market.scan.fetch_scan",side_effect=report_rows))
    stack.enter_context(patch("huohuo.data_plane.providers.akshare.AkShareProvider._call",side_effect=index_daily))
    def lifetime():
        sys.stdin.buffer.read()
        service.shutdown()
    threading.Thread(target=lifetime,daemon=True).start()
    print("ready",flush=True)
    service.serve_forever(poll_interval=.1)
