"""Populate only a fresh, controlled activity UAT database with a production-sized history."""
import hashlib
import json
import uuid
import sqlite3
import sys
from pathlib import Path

base = Path(sys.argv[1]).resolve()
runtime = json.loads((base / 'runtime.json').read_text())
instance = Path(runtime['instance']).resolve()
assert runtime['model'] == 'controlled' and runtime['provider'] == 'synthetic'
assert instance.parent == base / 'instances'
assert json.loads((instance / 'activity-seed.json').read_text())['external'] is False
config = json.loads((instance / 'instance.json').read_text())
assert Path(config['database']).resolve() == instance / 'business.sqlite'
db = sqlite3.connect(config['database'])
db.execute('PRAGMA foreign_keys=ON')
db.row_factory = sqlite3.Row
sample = db.execute("""SELECT j.job_id,x.execution_id,a.id AS attempt,v.id AS evidence,r.result_id,x.mandate_id
    FROM research_jobs j JOIN execution_jobs x USING(job_id) JOIN attempts a USING(execution_id)
    JOIN evidence v ON v.attempt_id=a.id JOIN research_job_results r USING(job_id)
    WHERE j.status='completed' ORDER BY v.created_at LIMIT 1""").fetchone()
assert sample and not db.execute("SELECT 1 FROM research_jobs WHERE job_id='scale-job-0000'").fetchone()
templates = {}
for table, key, source in [('research_jobs','job_id','job_id'),('executions','id','execution_id'),
                           ('execution_jobs','execution_id','execution_id'),('attempts','id','attempt'),
                           ('evidence','id','evidence'),('research_job_results','result_id','result_id')]:
    templates[table] = dict(db.execute(f'SELECT * FROM {table} WHERE {key}=?',(sample[source],)).fetchone())

def insert(table, **overrides):
    row = templates[table] | overrides
    db.execute(f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' for _ in row)})",tuple(row.values()))

with db:
    for n in range(1600):
        tag = f'{n:04d}'
        execution, job, attempt, evidence = [f'scale-{key}-{tag}' for key in ('run','job','attempt','evidence')]
        execution = str(uuid.UUID(int=n+1))
        evidence = hashlib.sha256(evidence.encode()).hexdigest()
        # Repeated timestamps exercise the unique-id tie breaker on page boundaries.
        at = templates['executions']['created_at'] + 1 + n // 8
        finding = dict(json.loads(templates['executions']['result']), execution_id=execution,
                       evidence_ids=[evidence], summary='合成研究 '+tag+' '+ 'x'*2400)
        encoded = json.dumps(finding,ensure_ascii=False)
        document = json.loads(templates['evidence']['document'])
        document['limitations'] = ['合成证据 '+tag+' '+ 'y'*3400]
        insert('research_jobs',job_id=job,dedupe_key=job)
        insert('executions',id=execution,request_key=execution,current_attempt=attempt,result=encoded,created_at=at,updated_at=at)
        insert('execution_jobs',execution_id=execution,job_id=job)
        insert('attempts',id=attempt,execution_id=execution)
        insert('evidence',id=evidence,attempt_id=attempt,document=json.dumps(document,ensure_ascii=False),created_at=at)
        insert('research_job_results',result_id='scale-result-'+tag,job_id=job,structured_result_json=encoded)
print(json.dumps({'mandate':sample['mandate_id'],'executions_added':1600,'evidence_added':1600}))
