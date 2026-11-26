"""Only used by explicit isolated history UAT; production package excludes this file."""
import json,runpy,sys,time
from pathlib import Path
from urllib.parse import urlsplit,parse_qs
from huohuo.server import Handler
config=json.loads(Path(sys.argv[1]).read_text())
root=Path(config['database']).parent
assert 'huohuo-plugin-phase5-pagination' in str(root)
original=Handler.handle_request

def controlled(self):
    parsed=urlsplit(self.path)
    if self.command=='GET' and parsed.path=='/executions':
        try:flags=json.loads((root/'history-test-control.json').read_text())
        except FileNotFoundError:flags={}
        if flags.get('fail'):return self.reply(503,{'error':'controlled_history_unavailable'})
        if flags.get('delay_status')==parse_qs(parsed.query).get('status',[''])[0]:time.sleep(3)
    return original(self)
Handler.handle_request=controlled
runpy.run_path(str(Path(__file__).with_name('phase5-sidecar.py')),run_name='__main__')
