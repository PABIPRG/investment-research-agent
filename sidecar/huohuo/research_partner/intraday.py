"""盘中条件委托共用的准入与只读投影。日历快照由实例在事务外刷新。"""
import json

from ..contracts import canonical
from ..execution import digest
from .source_adapters import quote_session
from .market_freshness import fresh_for_contact

INTERVALS = {'market_quote': 60, 'quote_snapshot': 900}


def is_monitor(scope, policy):
    return scope.get('operation') in INTERVALS and policy.get('mode', 'condition') == 'condition'


def session_state(now, calendar):
    try:
        trading = quote_session(now, calendar)
    except Exception:
        # 日历未刷新、覆盖区间外或不可读都不能推定开盘。
        return 'calendar_unavailable'
    if trading is True:
        return 'open'
    if trading is False:
        return 'waiting_open'
    return 'calendar_unavailable'


def project(view, sources, now):
    """只描述本次检查安排，不改委托生命周期、历史执行或共享来源时间。"""
    revision, monitoring = view['revision'], view['monitoring']
    if (view['mandate']['status'] != 'tracking' or not monitoring['enabled']
            or not is_monitor(revision['scope'], revision['contact_policy'])):
        return
    state = sources.quote_window(now)
    check = view['source_check']
    failure = view['failure_handling']
    unavailable = failure and failure['reason_code'] in ('source_unavailable', 'source_stale_or_unknown')
    if state == 'open' and (
            (check and check['status'] not in ('ok', 'collecting')) or
            (unavailable and (not check or check['checked_at'] <= failure['updated_at']))):
        state = 'awaiting_quote'
    monitoring['state'] = state
    interval = INTERVALS[revision['scope']['operation']]
    frequency = '每分钟' if interval == 60 else f'每 {interval // 60} 分钟'
    monitoring['detail'] = {
        'waiting_open': f'开市后{frequency}检查行情；休市期间不检查，不补跑。',
        'calendar_unavailable': '交易日历暂不可用；确认开市后自动继续检查。',
        'awaiting_quote': f'交易时段{frequency}重新检查；未取得有效报价，暂不能判断条件。',
        'open': f'交易时段{frequency}检查行情；缺失或过期的报价不用于判断条件。',
    }[state]


def can_dispatch(sources, db, row, revision, now):
    if not is_monitor(revision.scope, revision.contact_policy):
        return True
    if sources.quote_window(now) != 'open':
        return False
    # 采集与首次执行是两条独立路径。采集已开始或失败时，等待下一份可用报价。
    check = db.execute('SELECT status,checked_at FROM source_checks WHERE principal=? AND scope_key=?',
                       (row['principal_id'], digest(revision.scope))).fetchone()
    return not check or (check['status'] == 'ok' and
                         now-check['checked_at'] < INTERVALS[revision.scope['operation']])


def claim_filter(core, now):
    """已移交的任务可能在午休、重启或其他任务之后才被认领。
    在 LIMIT 之前筛选，让队列中的独立研究和明确约定时间的任务继续运行。
    """
    # 通过已登记的依赖核对同一用户、同一范围的检查结果，独立研究不受影响。
    opened = core.sources.quote_window(now) == 'open'
    intervals = ' '.join('WHEN ? THEN ?' for _ in INTERVALS)
    blocked = f"""EXISTS (
        SELECT 1 FROM tracking_dependencies d
        JOIN source_checks c ON c.scope_key=d.scope_key AND c.principal=executions.principal
        WHERE d.mandate_id=x.mandate_id AND d.revision=x.revision AND d.active=1
          AND (c.status!='ok' OR ?-c.checked_at >= CASE json_extract(r.scope_json,'$.operation') {intervals} END)
    )""" if opened else '1'
    values = (now, *(v for pair in INTERVALS.items() for v in pair)) if opened else ()
    placeholders = ','.join('?' for _ in INTERVALS)
    return (f""" AND NOT EXISTS (
        SELECT 1 FROM execution_jobs x
        JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
        WHERE x.execution_id=executions.id
          AND json_extract(r.scope_json,'$.operation') IN ({placeholders})
          AND COALESCE(json_extract(r.contact_policy_json,'$.mode'),'condition')='condition'
          AND {blocked}
    )""", (*INTERVALS, *values))


def closed_for_execution(core, db, execution_id, now):
    if core.sources.quote_window(now) == 'open':
        return False
    row = db.execute("""SELECT r.scope_json,r.contact_policy_json FROM execution_jobs x
        JOIN mandate_revisions r ON r.mandate_id=x.mandate_id AND r.revision=x.revision
        WHERE x.execution_id=?""", (execution_id,)).fetchone()
    return bool(row and is_monitor(json.loads(row[0]), json.loads(row[1])))


def defer_before_start(core, db, attempt, row):
    """认领和开始之间跨过休市边界。只交还尚未提交模型、取证或登记运行回执的执行。"""
    repo, eid = core.repo, row['id']
    if (json.loads(row['scope']).get('operation') not in INTERVALS
            or not closed_for_execution(core, db, eid, repo.clock())):
        return False
    if (attempt['runtime_receipt']
            or db.execute("SELECT 1 FROM events WHERE execution_id=? AND kind='model.submission_reserved'", (eid,)).fetchone()
            or db.execute("SELECT 1 FROM evidence WHERE attempt_id=?", (attempt['id'],)).fetchone()):
        return False
    # 现有执行与任务绑定不变。归还租约后，旧 token 失效，开市认领产生新代次。
    db.execute("""UPDATE research_jobs SET checkpoint_json=json_remove(checkpoint_json,
                  '$.initial_quote_event','$.intraday_quote') WHERE action='baseline_review'
                  AND job_id IN (SELECT job_id FROM execution_jobs WHERE execution_id=?)""", (eid,))
    db.execute("UPDATE attempts SET status='cancelled' WHERE id=?", (attempt['id'],))
    db.execute("""UPDATE executions SET status='queued', current_attempt=NULL,
                  revision=revision+1, updated_at=? WHERE id=?""", (repo.clock(), eid))
    repo._event(db, eid, 'execution.intraday_deferred', {'attempt_id': attempt['id']})
    return True


def refresh_waiting(core, db, principal, scope_key, event_id, document):
    """只处理尚未开始的报价复核。已领取、已完成和暂停的记录均保留原始资料。"""
    scope, now = document['scope'], core.repo.clock()
    rows = db.execute("""SELECT j.job_id,j.trigger_event_id,e.id,
        COALESCE(json_extract(j.checkpoint_json,'$.intraday_quote'),v.document) AS document
        FROM source_versions v JOIN research_jobs j ON j.trigger_event_id=v.event_id
        JOIN mandates m ON m.mandate_id=j.mandate_id
        LEFT JOIN execution_jobs x ON x.job_id=j.job_id LEFT JOIN executions e ON e.id=x.execution_id
        WHERE v.principal=? AND v.scope_key=? AND m.principal_id=v.principal
          AND j.status IN ('pending','running')
          AND m.status='tracking' AND m.current_revision=j.mandate_revision AND j.action='event_review'
          AND ((j.status='pending' AND x.job_id IS NULL) OR (j.status='running' AND e.status='queued'))""",
        (principal, scope_key)).fetchall()
    for row in rows:
        if row['trigger_event_id'] == event_id:
            # 相邻内容相同不会发新事件。仅更新当前任务的待用报价，原事件及历史证据不可变。
            db.execute("""UPDATE research_jobs SET checkpoint_json=json_set(checkpoint_json,
                          '$.intraday_quote',json(?)) WHERE job_id=?""", (canonical(document), row['job_id']))
        elif not fresh_for_contact(json.loads(row['document']), scope, now, core.service.calendar):
            # 过期报价已有新的变化事件接替，不用旧价格补跑。
            db.execute("""UPDATE research_jobs SET status='cancelled',last_error='已由新报价接替'
                          WHERE job_id=?""", (row['job_id'],))
            if row['id']:
                db.execute("""UPDATE executions SET status='cancelled',revision=revision+1,updated_at=?
                              WHERE id=?""", (now, row['id']))
                core.repo._event(db, row['id'], 'execution.quote_superseded', {'event_id': event_id})
