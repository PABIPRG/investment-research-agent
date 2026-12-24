"""来源相邻状态去重；A→B→A 是三次转换，不是两个全局内容桶。"""
from datetime import datetime, timezone

from huohuo.contracts import Invalid, canonical, text
from huohuo.execution import digest


def source_event_is_current(db, event_id):
    """旧快照留作历史，不因恢复委托或迟到结果重新取得当前资格。"""
    if not event_id or not event_id.startswith('SRC_'):
        return True
    row = db.market.current_event(event_id)
    return row is not None and row[0] == event_id


def record_source_transition(db, *, principal, scope_key, entity_id, source, version, document, observed_at,
                             replace_pending=None):
    """在调用方写事务内保存来源快照和当前头，返回 (event_id, changed)。

    调用方必须用同一事务在 changed=True 时 record_event，失败由整个事务回滚。
    本函数不自行提交、不启动事务、不发通知、不修改已存在的来源快照。
    """
    if not db.in_write_transaction:
        raise Invalid("来源转换必须处于调用方的写事务中")
    for value, name in ((principal, "principal"), (scope_key, "scope_key"), (entity_id, "entity_id"),
                        (source, "source"), (version, "content_version")):
        text(value, name, 300)
    if not isinstance(document, dict):
        raise Invalid("来源文档必须为对象")
    try:
        stamp = datetime.fromisoformat(observed_at)
        if stamp.tzinfo is None:
            raise ValueError()
        observed_at = stamp.astimezone(timezone.utc).isoformat()
    except (ValueError, TypeError):
        raise Invalid("来源观察时间需明确时区") from None
    head = db.market.head(principal, scope_key, source)
    if head is not None and head[1] == version and head[0] != replace_pending:
        return head[0], False
    previous = head[0] if head else None
    event_id = "SRC_" + digest(["adjacent-source-v1", principal, scope_key, source, previous, version])
    db.market.append_version(
        event_id=event_id,
        principal=principal,
        subject=entity_id,
        scope_key=scope_key,
        source=source,
        version=version,
        document=canonical(document),
        observed_at=observed_at,
    )
    db.market.replace_head(principal, scope_key, source, event_id, version, observed_at)
    return event_id, True
