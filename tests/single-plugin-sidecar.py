"""Fresh plugin-owned SQLite, deterministic source; no production provider calls."""
import json
import sys
import threading
import socket
from pathlib import Path
from huohuo.server import Service, guard_parent_lifetime
from huohuo.data_plane import SinaTencentProvider
from huohuo.data_plane.tasks import RESEARCH
from huohuo.market.quotes import exchange_metadata

bind_shutdown = guard_parent_lifetime()
config = json.loads(Path(sys.argv[1]).read_text())
connect, connect_ex = socket.socket.connect, socket.socket.connect_ex
def local_only(method):
    def guarded(self, address):
        if isinstance(address, tuple) and address[0] not in ('127.0.0.1', '::1', 'localhost'):
            raise RuntimeError('Controlled acceptance forbids external network')
        return method(self, address)
    return guarded
socket.socket.connect = local_only(connect)
socket.socket.connect_ex = local_only(connect_ex)
def unavailable_calendar():
    raise RuntimeError('Synthetic unavailable calendar; no external fetch')
def fixture(codes, indices=False):
    assert codes == ["600519"] and not indices
    return [{**exchange_metadata(code, "SSE"), "code": code, "source": "sina", "name": "单插件合成样本",
             "price": 12.1, "previous_close": 10, "as_of": "2026-11-25T07:00:00+00:00",
             "internal": "PRIVATE-EXCESS-FIELD"} for code in codes]

with Service(config) as service:
    registry = service.data_plane_registry
    registry.register(SinaTencentProvider(quote_reader=fixture))
    registry.connections.command(config["principal"], {
        "action": "update", "request_id": "controlled-quote", "connection_id": "sina_tencent",
        "expected_revision": 1, "scope": {"rules": [{"market": "CN", "capability": "quote_snapshot",
                                                    "rights": dict.fromkeys(RESEARCH, "allow")}]}})
    service.calendar.loader = unavailable_calendar
    bind_shutdown(service.shutdown)
    print(json.dumps({"event": "listening", "port": service.server_port}), flush=True)
    service.serve_forever(poll_interval=.1)
