"""Generate synthetic legacy input; never inspect an existing user instance."""
import json,sys
from pathlib import Path
from test_transfer_fixtures import package,mandate_entry
root=Path(sys.argv[1]).resolve()
assert str(root).startswith('/private/tmp/huohuo-plugin-phase5') or root == Path(__file__).resolve().parents[1]/'artifacts/huohuo-plugin-phase5-private'
p=root/'合成旧数据.json'
p.write_text(json.dumps(package(mandates=[mandate_entry()]),ensure_ascii=False,indent=2))
p.chmod(0o600)
print('Synthetic legacy package prepared')
