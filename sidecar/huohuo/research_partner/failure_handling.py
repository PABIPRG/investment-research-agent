"""现有执行/委托的失败分支。只读投影、核心恢复资格和异常联系共用事实。

不持有新的生命周期；结果、事件、命令回执、联系决定及队列仍归原所有者。
"""
import json
from datetime import datetime, timezone

from ..execution import Conflict, digest
from .baseline_policy import requires_comparison_baseline
from .events import mandate_event

REASONS = {
    'model_configuration': '本次研究的模型配置不可用',
    'model_call_failed': '本次模型调用未完成',
    'source_unavailable': '本次资料来源不可用',
    'source_stale_or_unknown': '所需资料缺失、过期或口径无法核验',
    'execution_interrupted': '本次执行中断，尚无完整结果',
    'model_admission_blocked': '本次执行未通过研究准入检查',
    'unknown': '本次未完成，具体原因需要进一步核对',
}
RECOVERY_HOOK = 'mandate.recovery_requested'


EXECUTION_QUERY = """SELECT e.id, e.status, e.updated_at,
        json_extract(e.result, '$.failure_code') AS failure_code,
        x.job_id, x.revision AS mandate_revision, x.generation, j.action
    FROM execution_jobs x JOIN executions e ON e.id=x.execution_id
    JOIN research_jobs j ON j.job_id=x.job_id WHERE x.mandate_id=?"""


def _execution(core, mid, execution_id):
    return core.store._connect().execute(
        EXECUTION_QUERY + ' AND e.id=?', (mid, execution_id)).fetchone()


def recovery_id(mid, execution, revision, generation):
    return 'OUT_' + digest(['failure-recovery-v1', mid, execution, revision, generation])[:32]


def _recovery_slot(db, first_id, now):
    """保留每次确认的独立 outbox 记录。沿主键找最新一次，兼容原版首条记录。"""
    event_id = first_id
    last = None
    while True:
        row = db.execute("""SELECT outbox_id, json_extract(payload_json, '$.expires_at') AS expires_at
                            FROM event_outbox WHERE outbox_id=?""", (event_id,)).fetchone()
        if row is None:
            break
        last = row
        event_id = 'OUT_' + digest(['reconfirm-expired-recovery', event_id])[:32]
    if last is not None:
        expires = last['expires_at']
        # 已经创建的任务有自己的生命周期，单凭事件超时不能断言任务未执行。
        routed = db.execute('SELECT 1 FROM research_jobs WHERE dedupe_key=?',
                            ('recovery:' + last['outbox_id'],)).fetchone()
        if routed or not isinstance(expires, (int, float)) or now < expires:
            return last['outbox_id'], True
    return event_id, False


def project(core, mid):
    """仅读持久记录；不采集、不创建任务或通知，不按自由错误文字猜测原因。"""
    m = core.store.get_mandate_internal(mid)
    if not m or m.status != 'tracking':
        return None
    db = core.store._connect()
    generation = db.execute('SELECT generation FROM mandate_generation WHERE mandate_id=?', (mid,)).fetchone()
    if not generation:
        return None
    row = db.execute(EXECUTION_QUERY + """
        AND x.revision=? AND x.generation=?
        ORDER BY e.created_at DESC, e.rowid DESC LIMIT 1""",
        (mid, m.current_revision, generation[0])).fetchone()
    if row is None or row['status'] not in {'failed', 'interrupted'}:
        return None
    revision = core.store.get_revision(mid, m.current_revision)
    if revision.scope.get('kind') or revision.basis.get('position_risk'):
        return None  # 类型化策略/风险流程继续由原领域解释。
    code = row['failure_code'] if row['status'] != 'interrupted' else 'execution_interrupted'
    code = code if code in REASONS else 'unknown'
    needs_baseline = requires_comparison_baseline(revision.contact_policy)
    progress = db.execute('SELECT baseline_json FROM mandate_progress WHERE mandate_id=?', (mid,)).fetchone()
    no_baseline = not progress or not json.loads(progress[0])
    blocked = needs_baseline and no_baseline
    scheduled = row['action'] == 'scheduled_delivery'
    # 自动发现只有在当前范围确已绑定来源 Hook 时才承诺继续检查。
    from .sources import trigger
    expected = trigger(revision.scope, revision.contact_policy)
    automatic = bool(expected) and all(any(all(saved.get(k) == v for k, v in t.items())
                                           for saved in revision.triggers) for t in expected)
    recovery_action = 'retry_baseline' if blocked else 'retry_failed' if row['action'] in {'scheduled_delivery', 'periodic_check', 'event_review'} else None
    responsibility = 'user' if blocked or scheduled else 'system' if automatic else 'unknown'
    impact = ('后续比较研究正在等待成功基准。' if blocked else
              '本次约定的资料交付未完成。' if scheduled else
              '本次无法判断提醒条件是否满足，不能据此认为未到价或没有变化。')
    next_step = ('可让火火核对原因，再由你决定是否重新建立研究基准。' if blocked else
                 '可让火火核对原因，并按当前资料补做一次；不能冒充原时点资料。' if scheduled else
                 '系统将按现有有效 Hook 继续检查；你也可以让火火解释本次失败。' if automatic else
                 '可让火火读取记录，核对当前跟进安排和可用处理方式。')
    if code in {'model_configuration', 'model_call_failed'}:
        responsibility = 'user'
        next_step = ('请查看这次执行的完整说明；通过账号菜单 → 设置 → 模型检查配置。处理后由你确认是否重新执行，本次不会自动重试。'
                     if code == 'model_configuration' else
                     '请查看这次执行的完整说明，核对网络、服务额度或限流状态，再确认是否重新执行；原失败记录保留。')
    first_id = recovery_id(mid, row['id'], m.current_revision, generation[0])
    slot, requested = _recovery_slot(db, first_id, core.repo.clock())
    if not requested and slot != first_id:
        next_step = '上次补做确认已过期，未创建研究任务。你可以重新确认，按当前资料补做一次。'
    inflight = db.execute("SELECT action FROM research_jobs WHERE mandate_id=? AND mandate_revision=? AND status IN ('pending','running')", (mid, m.current_revision)).fetchall()
    # 等待基准的事件复核不阻止用户重建基准；其余在途工作不能重复补做。
    recovering = bool(requested or any(r['action'] != 'event_review' or not blocked for r in inflight))
    return dict(mandate_id=mid, execution_id=row['id'], job_id=row['job_id'],
                mandate_revision=m.current_revision, generation=generation[0], reason_code=code,
                reason=REASONS[code], responsibility=responsibility, impact=impact,
                next_step='已提交后续处理，结果尚未确认；请先查看最新进度。' if recovering else next_step,
                recovery_action=None if recovering else recovery_action, recovering=recovering,
                updated_at=row['updated_at'])


def request_recovery(core, principal, mid, execution):
    h = project(core, mid)
    if not h or h['execution_id'] != execution or h['recovery_action'] != 'retry_failed':
        raise Conflict('本次记录已变化、已有后续任务或不支持补做，请读取最新委托')
    db = core.store._connect()
    if db.execute("SELECT 1 FROM research_jobs WHERE mandate_id=? AND status IN ('pending','running') LIMIT 1", (mid,)).fetchone():
        raise Conflict('已有研究等待或运行，请先核对现有任务')
    row = _execution(core, mid, execution)
    at = datetime.fromtimestamp(core.repo.clock(), timezone.utc)
    message = mandate_event(RECOVERY_HOOK, mid, revision=h['mandate_revision'], occurred_at=at,
        payload=dict(principal=principal, generation=h['generation'], failed_execution_id=execution,
                     action=row['action'], expires_at=core.repo.clock() + 3600,
                     recovery_note='用户明确要求按当前资料补做；不补造原时点资料。'))
    first_id = recovery_id(mid, execution, h['mandate_revision'], h['generation'])
    message.outbox_id, _ = _recovery_slot(db, first_id, core.repo.clock())
    core.store.enqueue_outbox([message])


def valid_recovery(core, event, job=None):
    """命令写入的可信事件不能被旧来源、旧代次或普通对话文字替代。"""
    p = event.payload
    if event.hook_type != RECOVERY_HOOK or event.producer != 'research-partner' or core.repo.clock() >= p.get('expires_at', 0):
        return False
    m = core.store.get_mandate_internal(p.get('mandate_id', ''))
    if not m or m.status != 'tracking' or m.principal_id != p.get('principal') or m.current_revision != p.get('revision'):
        return False
    db = core.store._connect()
    generation = db.execute('SELECT generation FROM mandate_generation WHERE mandate_id=?', (m.mandate_id,)).fetchone()
    if not generation or generation[0] != p.get('generation'):
        return False
    original = _execution(core, m.mandate_id, p.get('failed_execution_id'))
    if (not original or original['status'] not in {'failed', 'interrupted'}
            or original['mandate_revision'] != m.current_revision or original['generation'] != generation[0]
            or original['action'] != p.get('action') or p.get('action') not in {'scheduled_delivery', 'periodic_check', 'event_review'}):
        return False
    first_id = recovery_id(m.mandate_id, original['id'], m.current_revision, generation[0])
    current_id, requested = _recovery_slot(db, first_id, core.repo.clock())
    if not requested or event.event_id != current_id:
        return False
    return job is None or (job.mandate_id == m.mandate_id and job.mandate_revision == m.current_revision
                          and job.trigger_event_id == event.event_id and job.action == original['action']
                          and core.repo.clock() < p.get('expires_at', 0))
