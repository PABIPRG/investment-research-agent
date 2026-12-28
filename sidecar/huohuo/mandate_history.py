"""Bounded read models for the interactive mandate browser."""
import json

from .contracts import Invalid
from .execution import Missing, digest
from .notifications.presentation import decision_message, execution_conclusion

PAGE_SIZE = 5


def summarize(core, db, mid, view, *, facts=None):
    revision = view['mandate']['current_revision']
    latest = facts.latest if facts else db.history.latest(mid, revision)
    view['executions'] = [dict(latest)] if latest else []
    if latest:
        view['executions'][0]['result'] = {'error': latest['error']} if latest['error'] else None
    view['results'] = []
    decisions = ([facts.decision] if facts.decision else []) if facts else core.store.list_contact_decisions(mid, limit=1)
    view['decisions'] = [d.model_dump(mode='json') for d in decisions]
    if latest and view['execution_mode'] == 'program_price':
        if facts:
            stale = facts.stale
        else:
            row = db.history.stale(latest['job_id'])
            stale = bool(row[0]) if row else None
        if stale is not None:
            view['results'] = [{'stale': stale, 'job_id': latest['job_id'],
                                'structured_result': {'execution_id': latest['execution_id']}}]
            for d in facts.job_decisions if facts else core.store.list_contact_decisions_for_job(latest['job_id']):
                if not any(item['decision_id'] == d.decision_id for item in view['decisions']):
                    view['decisions'].append(d.model_dump(mode='json'))
    if view['baseline']:
        view['baseline'] = {'execution_id': view['baseline'].get('execution_id')}
    view['evidence'] = []
    view['counts'] = facts.counts if facts else {
        'research': db.history.execution_count(mid)[0],
        'notifications': db.history.decision_count(mid)[0],
        'evidence': db.history.evidence_count(mid),
    }
    states = facts.states if facts else set(db.history.states(mid, revision))
    view['active_execution'] = bool(states & {'queued', 'running'})
    view['retryable_execution'] = bool(states & {'failed', 'interrupted'}) and not view['active_execution']


def history_page(core, principal, mid, section, mode='first', cursor=None, *, chat=None):
    from .data_plane.mandate_reads import filter_results
    with core.store.read_snapshot() if chat is None else core.store.transaction():
        view = _page(core,principal,mid,section,mode,cursor)
        return filter_results(core.store,principal,view,local=chat is None,chat=chat)


def _page(core, principal, mid, section, mode, cursor):
    # Check ownership even for pages with no matching records.
    plan = core.service.get(core.context(principal), mid)
    db = core.store.repositories
    keys = {"research": "id", "activity": "id", "evidence": "id", "notifications": "decision_id",
            "sources": "event_id", "facts": "execution_id"}
    if section not in keys or mode not in ("first", "after", "at") or (mode == "first") != (cursor is None):
        raise Invalid("无效的历史分页")
    key = keys[section]
    scope_key = digest(plan["revision"]["scope"])
    rows = db.history.page(
        principal=principal,
        mid=mid,
        section=section,
        scope_key=scope_key,
        managed=bool(getattr(core.store, "source_gateway", None)),
        cursor=cursor,
        inclusive=mode == "at",
        limit=PAGE_SIZE + 1,
    )
    if rows is None:
        raise Missing("找不到指定的历史记录")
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
                    executions=[dict(db.history.execution_time(r['execution_id'])) for r in page])
    if section == 'evidence':
        return dict(result, evidence=[dict(json.loads(r['document']), evidence_id=r['id'],
                    attempt_id=r['attempt_id'], attempt_status=r['attempt_status']) for r in page])
    if section == 'notifications':
        result['decisions'] = [
            dict(db.history.decision(row).model_dump(mode='json'),
                 research_conclusion=decision_message(core.store, row['decision_id'], research_only=True))
            for row in page
        ]
        ids = [r['decision_id'] for r in page]
        result['notifications'] = core.notifications.list(principal, decision_ids=ids)['items'] if ids else []
    else:
        result['executions'] = []
        for row in page:
            execution = dict(core.repo._view(row,local=True), mandate_revision=row['mandate_revision'])
            if execution['scope'].get('operation') == 'market_brief' or execution['status'] == 'failed':
                execution['research_conclusion'] = execution_conclusion(core.store, execution['execution_id'])
            result['executions'].append(execution)
    jobs = {r['job_id'] for r in page if r['job_id']}
    result['results'], result['evidence'] = [], []
    for job in jobs:
        saved = db.history.job_results(mid, job)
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
            rows = db.history.job_evidence(mid, job, sorted(refs), PAGE_SIZE)
            result['evidence'].extend(dict(json.loads(r['document']), evidence_id=r['id'],
                attempt_id=r['attempt_id'], attempt_status=r['attempt_status']) for r in rows)
    return result
