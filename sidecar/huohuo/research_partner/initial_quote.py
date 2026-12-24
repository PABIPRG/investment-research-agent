"""普通盘中委托的初查与首次报价。仅在持有业务库写事务时配对和交接。"""
import json
from datetime import datetime

from ..execution import digest
from ..market.source_transitions import source_event_is_current
from .baseline_policy import requires_comparison_baseline
from .intraday import is_monitor
from .market_freshness import fresh_for_contact
from .market_sources import content_version


def baseline_key(mid, revision, generation):
    return f'baseline:{mid}:{revision}:{generation}'


def _awaiting_creation(db, mid, revision):
    # 来源 catch_up 可能先于分批发布的创建事件。失败或已消费的事件不阻塞队列。
    return db.execute("""WITH awaiting AS (
            SELECT aggregate_id,event_type,payload_json FROM event_outbox WHERE status='pending'
            UNION ALL
            SELECT o.aggregate_id,o.event_type,o.payload_json FROM event_inbox i
            JOIN event_outbox o ON o.outbox_id=i.event_id WHERE i.status='pending'
        ) SELECT 1 FROM awaiting WHERE aggregate_id=? AND json_extract(payload_json,'$.revision')=?
          AND event_type IN ('mandate.created','mandate.requirements_completed','mandate.resumed')
          LIMIT 1""", (mid, revision)).fetchone() is not None


def _identity(doc, scope, now):
    if (doc.get('scope') != scope or doc.get('status') != 'ok'
            or not fresh_for_contact(doc, scope, now)):
        return None
    if scope['operation'] == 'quote_snapshot':
        return (doc.get('source'), doc.get('method')), datetime.fromisoformat(doc['data_as_of']), digest(doc['values'])
    # market_quote 的文档来源是适配器名。另核对实际提供方和行内报价时间。
    row = doc['values']['items'][0]
    provider = row.get('source') or doc['raw'].get('source')
    if not provider:
        return None
    origin = doc.get('source'), doc.get('method'), provider, doc['raw'].get('source')
    return origin, datetime.fromisoformat(row['as_of']), content_version(doc)


def _bind(db, job_id, event_id, document_json):
    db.execute("""UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
               '$.initial_quote_event', ?, '$.intraday_quote', json(?)) WHERE job_id=?""",
               (event_id, document_json, job_id))


def _covered(db, initial, review, document, revision, now):
    # finish 已把结果和回执原子写入，tick 尾部才消费 result_outbox。
    # 仅接受此次成功执行实际引用的唯一证据，不用基准摘要、模型自报数值或历史价格猜测。
    if initial['execution_status'] != 'succeeded' or initial['stale']:
        return False
    refs = json.loads(initial['result']).get('evidence_ids', [])
    if len(refs) != 1:
        return False
    evidence = db.execute('SELECT document FROM evidence WHERE id=? AND attempt_id=?',
                          (refs[0], initial['current_attempt'])).fetchone()
    if not evidence:
        return False
    actual = json.loads(evidence[0])
    pinned = json.loads(initial['checkpoint_json'])
    if pinned.get('initial_quote_event'):
        if pinned['initial_quote_event'] != review['trigger_event_id']:
            return False
        # 相邻轮询可能已经刷新了尚在等候的复核报价。初查只认领取当时绑定的那一份。
        document = pinned['intraday_quote']
        return actual == document and fresh_for_contact(actual, revision.scope, now)
    observed = _identity(actual, revision.scope, now)
    candidate = _identity(document, revision.scope, now)
    if not observed or not candidate or observed[0] != candidate[0]:
        return False
    if observed == candidate:
        # 独立初查也要保留经核实的来源事件，延迟发送前才能复核是否已被新报价替代。
        _bind(db, initial['job_id'], review['trigger_event_id'], evidence[0])
        return True
    if (initial['status'] == 'running' and observed[1] < candidate[1]
            and not requires_comparison_baseline(revision.contact_policy)):
        # 仅处理尚未接收的迟到核价。保留两次执行，较早的报价不再获得新的提醒资格。
        db.execute("""UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
                      '$.superseded_by_quote', ?) WHERE job_id=?""", (review['trigger_event_id'], initial['job_id']))
    return False


def _already_paired(db, row, initial):
    # 已经绑定或核对过的事件不可重复使用。独立取证尚未返回时可继续等待当前报价。
    if json.loads(initial['checkpoint_json']).get('initial_quote_event'):
        return True
    previous = db.execute("""SELECT status,trigger_event_id FROM research_jobs
        WHERE mandate_id=? AND mandate_revision=? AND action='event_review'
          AND job_id!=? AND json_extract(checkpoint_json,'$.initial_job')=?""",
        (row['mandate_id'], row['mandate_revision'], row['job_id'], initial['job_id']))
    for review in previous:
        if review['status'] == 'cancelled':
            continue
        if review['status'] != 'pending' or source_event_is_current(db, review['trigger_event_id']):
            return True
    return False


def hold_review(db, row, revision, now):
    """派发前等待同代初查。确认已覆盖的来源任务留存关联，不另建执行、证据或联系决定。"""
    if (row['action'] != 'event_review' or not is_monitor(revision.scope, revision.contact_policy)
            or 'position_risk' in revision.basis or 't_trade' in revision.basis):
        return False
    mid, rev, generation = row['mandate_id'], row['mandate_revision'], row['generation']
    source = db.execute('SELECT document FROM source_versions WHERE event_id=? AND principal=? AND scope_key=?',
                        (row['trigger_event_id'], row['principal_id'], digest(revision.scope))).fetchone()
    if not source:
        return False  # 投资事实、手动补做等事件不参与。
    if not source_event_is_current(db, row['trigger_event_id']):
        db.execute("""UPDATE research_jobs SET status='cancelled',last_error='已由新报价接替'
                      WHERE job_id=?""", (row['job_id'],))
        return True
    initial = db.execute("""SELECT j.job_id,j.status,j.checkpoint_json,e.id,e.status AS execution_status,
            e.current_attempt,e.result,r.stale
        FROM research_jobs j LEFT JOIN execution_jobs x ON x.job_id=j.job_id
        LEFT JOIN executions e ON e.id=x.execution_id
        LEFT JOIN research_job_results r ON r.job_id=j.job_id AND r.run_id=e.current_attempt
        WHERE j.dedupe_key=? AND j.action='baseline_review' AND j.mandate_id=? AND j.mandate_revision=?
          AND (x.job_id IS NULL OR x.generation=?)""",
        (baseline_key(mid, rev, generation), mid, rev, generation)).fetchone()
    if not initial:
        return _awaiting_creation(db, mid, rev)
    if initial['status'] not in ('pending', 'running', 'completed'):
        return False
    checkpoint = json.loads(row['checkpoint_json'])
    if 'initial_job' not in checkpoint and _already_paired(db, row, initial):
        return False
    document = checkpoint.get('intraday_quote') or json.loads(source[0])
    if not fresh_for_contact(document, revision.scope, now):
        return False
    if 'initial_job' not in checkpoint:
        db.execute("""UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json, '$.initial_job', ?)
                      WHERE job_id=?""", (initial['job_id'], row['job_id']))
    if initial['status'] == 'pending' or initial['execution_status'] in ('queued', 'running'):
        return True
    if not _covered(db, initial, row, document, revision, now):
        return False
    db.execute("""UPDATE research_jobs SET status='cancelled',
                  checkpoint_json=json_set(checkpoint_json, '$.covered_by', ?)
                  WHERE job_id=?""", (initial['id'], row['job_id']))
    return True


def bind_on_claim(db, execution, now):
    """到实际领取时才固定待用报价。正在取证的初查绝不被后来到达的行情改写。"""
    scope = json.loads(execution['scope'])
    if scope.get('operation') not in ('market_quote', 'quote_snapshot'):
        return
    pair = db.execute("""SELECT b.job_id,q.trigger_event_id,r.contact_policy_json,
            COALESCE(json_extract(q.checkpoint_json,'$.intraday_quote'),v.document) AS document
        FROM execution_jobs x JOIN research_jobs b ON b.job_id=x.job_id
        JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
        JOIN research_jobs q ON q.mandate_id=x.mandate_id AND q.mandate_revision=x.revision
        JOIN source_versions v ON v.event_id=q.trigger_event_id
        WHERE x.execution_id=? AND b.action='baseline_review' AND x.generation=b.cancel_generation
          AND q.action='event_review' AND q.status='pending'
          AND json_extract(q.checkpoint_json,'$.initial_job')=b.job_id
          AND v.principal=? AND v.scope_key=?""", (execution['id'], execution['principal'], digest(scope))).fetchone()
    # 需比较基准的语义研究沿用原来的独立取证，避免新事件使初查基准失去建立资格。
    if (pair and not requires_comparison_baseline(json.loads(pair['contact_policy_json']))
            and source_event_is_current(db, pair['trigger_event_id'])
            and fresh_for_contact(json.loads(pair['document']), scope, now)):
        _bind(db, pair['job_id'], pair['trigger_event_id'], pair['document'])
