"""Private upgrade fault fixture: shipped service code, controlled sources only."""
import json, os, runpy, sqlite3, sys, time
from pathlib import Path
config = json.loads(Path(sys.argv[1]).read_text())
root = Path(config['database']).parent

def gate(point):
    try: selected = json.loads((root / 'fault.json').read_text()).get('point')
    except FileNotFoundError: return
    if selected != point: return
    (root / 'fault-reached.json').write_text(json.dumps({'point': point, 'pid': os.getpid()}))
    while True: time.sleep(.05)

connect = sqlite3.connect
class FaultConnection(sqlite3.Connection):
    def backup(self, target, *args, **kwargs):
        # Simulate an interrupted output file before a complete backup is published.
        try: point = json.loads((root / 'fault.json').read_text()).get('point')
        except FileNotFoundError: point = None
        if point == 'backup-write':
            target.execute('CREATE TABLE partial_backup(value)')
            target.commit()
            gate('backup-write')
        return super().backup(target, *args, **kwargs)
    def execute(self, statement, *args, **kwargs):
        result = super().execute(statement, *args, **kwargs)
        if 'INSERT INTO phase6_upgrade_fixture' in statement: gate('migration-transaction')
        return result

def wrapped(*args, **kwargs):
    kwargs.setdefault('factory', FaultConnection)
    return connect(*args, **kwargs)
sqlite3.connect = wrapped
runpy.run_path(str(Path(__file__).with_name('phase5-sidecar.py')), run_name='__main__')
