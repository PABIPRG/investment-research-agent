"""Fresh plugin-owned SQLite, deterministic source; no production provider calls."""
import json
import sys
import threading
import socket
from pathlib import Path
from huohuo.server import Service, guard_parent_lifetime
from huohuo.research import snapshot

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
def fixture(scope):
    return snapshot(scope, lambda _: ({"rc": 0, "data": {"diff": [{
        "f12": "600519", "f14": "单插件合成样本", "f2": 12.1, "f18": 10,
        "f124": 1795564800}]}}, "https://example.invalid/single-plugin-fixture"))

with Service(config, researcher=fixture) as service:
    service.calendar.loader = unavailable_calendar
    bind_shutdown(service.shutdown)
    print(json.dumps({"event": "listening", "port": service.server_port}), flush=True)
    service.serve_forever(poll_interval=.1)
