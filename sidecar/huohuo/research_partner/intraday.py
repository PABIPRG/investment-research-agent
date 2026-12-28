"""盘中条件委托共用的准入与只读投影。日历快照由实例在事务外刷新。"""
import json

from ..contracts import canonical
from ..execution import digest
from .source_adapters import quote_session
from .market_freshness import fresh_for_contact

INTERVALS = {'market_quote': 60, 'quote_snapshot': 900}


def is_monitor(scope, policy):
    return scope.get('operation') in INTERVALS and policy.get('mode', 'condition') == 'condition'


def approved_state(check, operation, now):
    """A controlled job needs its own recent calendar and quote check, never another account's."""
    from .source_adapters import quote_session_date
    if quote_session_date(now) is None:
        return 'waiting_open'
    if not check or not 0 <= now - check['checked_at'] < INTERVALS[operation]:
        return 'calendar_unavailable'
    if check['status'] == 'idle':
        return 'waiting_open'
    if check['status'] == 'calendar_unavailable':
        return 'calendar_unavailable'
    return 'open' if check['status'] == 'ok' else 'awaiting_quote'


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
    if not is_monitor(revision['scope'], revision['contact_policy']):
        return
    # 约定频率在休市、暂停或等待资料源时仍可查看，不代表正在检查。
    interval = INTERVALS[revision['scope']['operation']]
    monitoring['interval_seconds'] = interval
    if view['mandate']['status'] != 'tracking' or not monitoring['enabled']:
        return
    check = view['source_check']
    state = (approved_state(check, revision['scope']['operation'], now)
             if view.get('source_agreement') else sources.quote_window(now))
    failure = view['failure_handling']
    unavailable = failure and failure['reason_code'] in ('source_unavailable', 'source_stale_or_unknown')
    if state == 'open' and (
            (check and check['status'] not in ('ok', 'collecting')) or
            (unavailable and (not check or check['checked_at'] <= failure['updated_at']))):
        state = 'awaiting_quote'
    monitoring['state'] = state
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
    if getattr(sources.store, 'source_gateway', None):
        from ..data_plane.agreement_targets import mandates
        target = next(mandates(sources.store.source_gateway.registry, row['principal_id'], row['mandate_id']), None)
        if not target or not target.current:
            return False
        check = db.discovery.check(target.principal, target.scope_key)
        return approved_state(check, revision.scope['operation'], now) == 'open'
    if sources.quote_window(now) != 'open':
        return False
    # 采集与首次执行是两条独立路径。采集已开始或失败时，等待下一份可用报价。
    check = db.discovery.check(row['principal_id'], digest(revision.scope))
    return not check or (check['status'] == 'ok' and
                         now-check['checked_at'] < INTERVALS[revision.scope['operation']])


def closed_for_execution(core, db, execution_id, now):
    row = db.jobs.revision_for_execution(execution_id)
    if not row or not is_monitor(json.loads(row[0]), json.loads(row[1])):
        return False
    if getattr(core.store, 'source_gateway', None):
        binding = db.jobs.execution_binding(execution_id)
        if not binding or not binding['scope_key']:
            return True
        check = db.discovery.check(binding['principal'], binding['scope_key'])
        return approved_state(check, json.loads(row[0])['operation'], now) != 'open'
    return core.sources.quote_window(now) != 'open'


def defer_before_start(core, db, attempt, row):
    """认领和开始之间跨过休市边界。只交还尚未提交模型、取证或登记运行回执的执行。"""
    repo, eid = core.repo, row['id']
    if (json.loads(row['scope']).get('operation') not in INTERVALS
            or not closed_for_execution(core, db, eid, repo.clock())):
        return False
    if (attempt['runtime_receipt']
            or db.executions.submitted_model(eid)
            or db.executions.has_evidence(attempt['id'])):
        return False
    if getattr(core.store, 'source_gateway', None):
        from ..contracts import Invalid
        from ..data_plane.bound_jobs import current
        binding = db.jobs.execution_binding(eid)
        if not binding or not binding['scope_key']:
            return False
        try:
            current(core.store, binding['principal'], binding['target'], binding['scope_key'])
        except Invalid:
            return False  # 来源撤销、停用或改约不属于休市，不能凭旧任务重排。
    # 现有执行与任务绑定不变。归还租约后，旧 token 失效，开市认领产生新代次。
    db.jobs.forget_unstarted_quote(eid)
    db.executions.end_attempt('cancelled', attempt['id'])
    db.executions.change_status('queued', repo.clock(), eid)
    repo._event(db, eid, 'execution.intraday_deferred', {'attempt_id': attempt['id']})
    return True


def refresh_waiting(core, db, principal, scope_key, event_id, document):
    """只处理尚未开始的报价复核。已领取、已完成和暂停的记录均保留原始资料。"""
    scope, now = document['scope'], core.repo.clock()
    rows = db.jobs.waiting_quotes(principal, scope_key)
    for row in rows:
        if row['trigger_event_id'] == event_id:
            # 相邻内容相同不会发新事件。仅更新当前任务的待用报价，原事件及历史证据不可变。
            db.jobs.refresh_quote(canonical(document), row['job_id'])
        elif not fresh_for_contact(json.loads(row['document']), scope, now, core.service.calendar):
            # 过期报价已有新的变化事件接替，不用旧价格补跑。
            db.jobs.supersede_quote(row['job_id'])
            if row['id']:
                db.executions.change_status('cancelled', now, row['id'])
                core.repo._event(db, row['id'], 'execution.quote_superseded', {'event_id': event_id})
