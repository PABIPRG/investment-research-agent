"""Private storage-pressure fixture; never packaged. Real service and synthetic-only sources."""
import json,runpy,sys,time
from pathlib import Path
config=json.loads(Path(sys.argv[1]).read_text())
root=Path(config['database']).parent
assert 'huohuo-plugin-phase5-storage' in str(root)
if (root/'storage-pressure.json').exists():
    for _ in range(384):
        sys.stderr.write('SYNTHETIC_DIAGNOSTIC '.ljust(32767,'.')+'\n');sys.stderr.flush();time.sleep(.002)
runpy.run_path(str(Path(__file__).with_name('phase5-sidecar.py')),run_name='__main__')
