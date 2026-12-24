"""策略结果走核心 outbox 和任务历史；不自动生成通知或改变研究基准。"""
from datetime import datetime, timezone
from .contracts import canonical
from .execution import digest


def receive(core, row, result, stale):
    db = core.store.repositories; at = datetime.fromtimestamp(core.repo.clock(),timezone.utc).isoformat()
    rid = 'RES_'+row['attempt_id'].replace('-','')
    db.jobs.save_strategy_result(
        result_id=rid,
        job_id=row['job_id'],
        run_id=row['attempt_id'],
        outcome='completed' if result['status']=='succeeded' else 'failed',
        structured_result_json=canonical(result),
        evidence_batch_id=digest(result.get('evidence_ids',[])),
        gaps_json='[]',
        change_summary=result.get('summary',''),
        contact_suggestion_json='{}',
        stale=int(stale),
        received_at=at,
    )
    if not stale:
        db.jobs.finish_strategy(
            'completed' if result['status']=='succeeded' else 'failed', at, result.get('error'),
            row['job_id'],
        )
    db.jobs.acknowledge(canonical({'result_id':rid,'stale':stale}), row['attempt_id'])
