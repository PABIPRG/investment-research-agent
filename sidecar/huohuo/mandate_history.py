"""Bounded read models for the interactive mandate browser."""
import json

from .contracts import Invalid
from .execution import Missing, digest
from .notifications.presentation import decision_message, execution_conclusion

PAGE_SIZE = 5
EXECUTIONS = " executions e JOIN execution_jobs x ON x.execution_id=e.id "
EVIDENCE = """ evidence v JOIN attempts a ON a.id=v.attempt_id
               JOIN execution_jobs x ON x.execution_id=a.execution_id """
RESULTS = "research_job_results r JOIN execution_jobs x USING(job_id)"


def summarize(core, db, mid, view):
    revision = view['mandate']['current_revision']
    latest = db.execute(
        "SELECT e.id AS execution_id,e.status,e.created_at,e.updated_at,substr(json_extract(e.result,'$.error'),1,240) AS error,x.revision AS mandate_revision,x.job_id FROM "
        + EXECUTIONS + " WHERE x.mandate_id=? ORDER BY (x.revision=?) DESC,e.created_at DESC,e.id DESC LIMIT 1",
        (mid, revision)).fetchone()
    view['executions'] = [dict(latest)] if latest else []
    if latest:
        view['executions'][0]['result'] = {'error': latest['error']} if latest['error'] else None
    view['results'] = []
    view['decisions'] = [d.model_dump(mode='json') for d in core.store.list_contact_decisions(mid, limit=1)]
    if latest and view['execution_mode'] == 'program_price':
        row = db.execute("SELECT stale FROM research_job_results WHERE job_id=?", (latest['job_id'],)).fetchone()
        if row:
            view['results'] = [{'stale': bool(row[0]), 'job_id': latest['job_id'],
                                'structured_result': {'execution_id': latest['execution_id']}}]
            for d in core.store.list_contact_decisions_for_job(latest['job_id']):
                if not any(item['decision_id'] == d.decision_id for item in view['decisions']):
                    view['decisions'].append(d.model_dump(mode='json'))
    if view['baseline']:
        view['baseline'] = {'execution_id': view['baseline'].get('execution_id')}
    view['evidence'] = []
    view['counts'] = {
        'research': db.execute("SELECT count(*) FROM execution_jobs WHERE mandate_id=?", (mid,)).fetchone()[0],
        'notifications': db.execute("SELECT count(*) FROM contact_decisions WHERE mandate_id=?", (mid,)).fetchone()[0],
        'evidence': db.execute("SELECT count(*) FROM " + EVIDENCE + " WHERE x.mandate_id=?", (mid,)).fetchone()[0],
    }
    states = {r[0] for r in db.execute("SELECT DISTINCT e.status FROM " + EXECUTIONS +
              " WHERE x.mandate_id=? AND x.revision=?", (mid, revision))}
    view['active_execution'] = bool(states & {'queued', 'running'})
    view['retryable_execution'] = bool(states & {'failed', 'interrupted'}) and not view['active_execution']


def history_page(core, principal, mid, section, mode='first', cursor=None):
    # Check ownership even for pages with no matching records.
    plan = core.service.get(core.context(principal), mid)
    db = core.store._connect()
    tables = {
        'research': (EXECUTIONS, 'e', 'id', 'x.mandate_id', mid),
        'activity': (EXECUTIONS, 'e', 'id', 'x.mandate_id', mid),
        'evidence': (EVIDENCE, 'v', 'id', 'x.mandate_id', mid),
        'notifications': ('contact_decisions d', 'd', 'decision_id', 'd.mandate_id', mid),
        'sources': ('source_versions s', 's', 'event_id', 's.scope_key', digest(plan['revision']['scope'])),
        'facts': ('investment_run_facts f JOIN execution_jobs x USING(execution_id)', 'f', 'execution_id', 'x.mandate_id', mid),
    }
    if section not in tables or mode not in ('first', 'after', 'at') or (mode == 'first') != (cursor is None):
        raise Invalid('无效的历史分页')
    table, alias, key, owner, value = tables[section]
    fields = {'research': 'e.*,x.revision AS mandate_revision,x.job_id',
              'activity': """e.id,e.status,e.created_at,e.updated_at,x.revision AS mandate_revision,
                  json_extract(e.scope,'$.operation') AS operation,
                  (SELECT json_extract(r.basis_json, '$.entity_confirmation.label') FROM mandate_revisions r
                     WHERE r.mandate_id=x.mandate_id AND r.revision=x.revision
                       AND json_extract(r.basis_json,'$.entity_confirmation.entity_id') =
                           json_extract(e.scope,'$.entity_id')) AS subject_label,
                  substr(json_extract(e.result,'$.summary'),1,1601) AS summary,
                  substr(json_extract(e.result,'$.error'),1,241) AS error,
                  json_array_length(e.result,'$.evidence_ids') AS evidence_count,
                  EXISTS(SELECT 1 FROM json_each(e.result,'$.judgements') j
                    WHERE json_extract(j.value,'$.judgement') IN ('unknown','error')) AS uncertain""",
              'evidence': 'v.*,a.status AS attempt_status',
              'sources': 's.event_id,s.version,s.source,s.observed_at'}.get(section, alias + '.*')
    query = ' FROM ' + table + ' WHERE ' + owner + '=?'
    params = [value]
    if section == 'activity':
        query += " AND e.status IN ('succeeded','failed','interrupted')"
    if section == 'sources':
        query += ' AND s.principal=?'
        params.append(principal)
    # Use the record's stable timestamp and unique id as a keyset, also for notification deep links.
    stamp = {'sources': 'observed_at', 'facts': None}.get(section, 'created_at')
    ordering = ([alias + '.' + stamp] if stamp else []) + [alias + '.' + key]
    if cursor is not None:
        anchor = db.execute('SELECT ' + ','.join(ordering) + query + ' AND ' + alias + '.' + key + '=?',
                            [*params, cursor]).fetchone()
        if anchor is None:
            raise Missing('找不到指定的历史记录')
        operator = '<=' if mode == 'at' else '<'
        query += ' AND (' + ','.join(ordering) + ')' + operator + '(' + ','.join('?' for _ in anchor) + ')'
        params.extend(tuple(anchor))
    rows = db.execute('SELECT ' + fields + query + ' ORDER BY ' + ','.join(x+' DESC' for x in ordering)
                      + ' LIMIT ?', [*params, PAGE_SIZE + 1]).fetchall()
    page = rows[:PAGE_SIZE]
    result = {'next_cursor': page[-1][key] if len(rows) > PAGE_SIZE else None}
    if section == 'activity':
        def excerpt(value, limit):
            return value[:limit] + ('…' if len(value) > limit else '') if value else None
        executions = []
        for r in page:
            conclusion = execution_conclusion(core.store, r['id']) if r['operation'] == 'market_brief' else None
            summary = conclusion['body'] if conclusion and r['status'] == 'succeeded' else r['summary']
            error = conclusion['body'] if conclusion and r['status'] == 'failed' else r['error']
            executions.append({
                'execution_id': r['id'], 'status': r['status'], 'created_at': r['created_at'],
                'updated_at': r['updated_at'], 'mandate_revision': r['mandate_revision'],
                'subject_label': r['subject_label'],
                'result': {'summary': excerpt(summary, 1600), 'error': excerpt(error, 240)},
                'evidence_count': r['evidence_count'], 'has_uncertain_judgements': bool(r['uncertain']),
            })
        return dict(result, executions=executions)
    if section == 'sources':
        return dict(result, sources=[dict(row) for row in page])
    if section == 'facts':
        return dict(result, fact_snapshots=[dict(r, members=json.loads(r['members'])) for r in page],
                    executions=[dict(db.execute('SELECT id AS execution_id,created_at FROM executions WHERE id=?',
                                                (r['execution_id'],)).fetchone()) for r in page])
    if section == 'evidence':
        return dict(result, evidence=[dict(json.loads(r['document']), evidence_id=r['id'],
                    attempt_id=r['attempt_id'], attempt_status=r['attempt_status']) for r in page])
    if section == 'notifications':
        result['decisions'] = [
            dict(core.store._decision_from_row(row).model_dump(mode='json'),
                 research_conclusion=decision_message(core.store, row['decision_id'], research_only=True))
            for row in page
        ]
        ids = [r['decision_id'] for r in page]
        result['notifications'] = core.notifications.list(principal, decision_ids=ids)['items'] if ids else []
    else:
        result['executions'] = []
        for row in page:
            execution = dict(core.repo._view(row), mandate_revision=row['mandate_revision'])
            if execution['scope'].get('operation') == 'market_brief' or execution['status'] == 'failed':
                execution['research_conclusion'] = execution_conclusion(core.store, execution['execution_id'])
            result['executions'].append(execution)
    jobs = {r['job_id'] for r in page if r['job_id']}
    result['results'], result['evidence'] = [], []
    for job in jobs:
        saved = db.execute('SELECT r.job_id,r.stale,r.evidence_batch_id,r.structured_result_json,x.execution_id FROM '
                           + RESULTS + ' WHERE x.mandate_id=? AND r.job_id=?', (mid, job)).fetchall()
        for r in saved:
            result['results'].append(dict(job_id=job, stale=bool(r['stale']), evidence_batch_id=r['evidence_batch_id'],
                                          structured_result=json.loads(r['structured_result_json'])))
        # Only hydrate a few explicitly referenced documents per record. Every saved
        # reference remains accessible through its own evidence link and the evidence tab.
        refs = set()
        if section == 'research':
            run = next(row for row in page if row['job_id'] == job)
            refs.update((json.loads(run['result']) if run['result'] else {}).get('evidence_ids') or [])
        else:
            refs.update(r['evidence_ref'] for r in page if r['job_id'] == job and r['evidence_ref'])
            for item in result['results']:
                if item['job_id'] == job:
                    refs.update(item['structured_result'].get('evidence_ids') or [])
        if refs:
            rows = db.execute('SELECT v.*,a.status AS attempt_status FROM ' + EVIDENCE +
                ' WHERE x.mandate_id=? AND x.job_id=? AND v.id IN (SELECT value FROM json_each(?))'
                ' ORDER BY v.created_at,v.id LIMIT ?', (mid,job,json.dumps(sorted(refs)),PAGE_SIZE))
            result['evidence'].extend(dict(json.loads(r['document']), evidence_id=r['id'],
                attempt_id=r['attempt_id'], attempt_status=r['attempt_status']) for r in rows)
    return result
