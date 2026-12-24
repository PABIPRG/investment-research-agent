"""Seed only the explicitly named, stopped local history acceptance instance."""
from storage_fixtures import raw_connection
import json,sys
from pathlib import Path
from huohuo.execution import Repository
config_path=Path(sys.argv[1]).resolve()
assert 'huohuo-plugin-phase5-pagination' in str(config_path), 'Only explicit isolated pagination fixtures'
assert not (config_path.parent/'runtime-owner.lock').exists(), 'Stop the isolated host before seeding'
c=json.loads(config_path.read_text());r=Repository(c['database'])
# Run with the isolated host stopped; these are archived synthetic states, not runnable jobs.
states=['failed']*65+['succeeded']*60+['cancelled']*20+['interrupted']*5
for i,s in enumerate(states):
 r.clock=lambda i=i:1700000000+i//10
 item=r.create(c['principal'],'history-fixture-'+str(i),{'entity_id':'SEC:CN:A:000001','exchange':'SZSE','operation':'quote_snapshot'},f'历史分页合成记录 {i+1:03d} · {s}')
 with raw_connection(r, write=True) as db:db.execute('UPDATE executions SET status=? WHERE id=?',(s,item['execution_id']))
print('Seeded 150 explicitly synthetic terminal records')
