# -*- coding: utf-8 -*-
"""有界自适应消推：分数可以参与软消息放行，但不能越过硬约束。

设计边界：

- 只有用户显式设置为 ``enforce`` 才改变发送集合；``shadow`` 只记录“本来会
  怎么判”，不改变投递。
- 只作用于 ``condition`` / ``periodic_check`` 的 ``met`` 候选；到期提醒、定时
  交付、持仓风险、``unknown`` / ``error`` 永远不因分数被降级。
- 阈值、日/周配额都有上下界；学习只做小步、可审计的调整，不追求把打开率
  最大化，也不自动扩大渠道或修改委托条款。
"""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from ..contracts import Invalid
from ..execution import Conflict
from .priority import score_for

ADAPTIVE_VERSION = "v1"
ADAPTIVE_MODES = {"off", "shadow", "enforce"}
SOFT_MODES = {"condition", "periodic_check"}
FEEDBACK_EVENTS = {
    "opened",
    "clicked",
    "useful",
    "useless",
    "action",
    "muted",
    "unsubscribed",
    "snoozed",
}
POSITIVE_EVENTS = {"opened", "clicked", "useful", "action"}
NEGATIVE_EVENTS = {"useless", "muted", "unsubscribed", "snoozed"}
DEFAULT_POLICY = {
    "mode": "off",
    "threshold": 50,
    "min_threshold": 20,
    "max_threshold": 80,
    "daily_cap": 20,
    "weekly_cap": 100,
    "version": 0,
    "updated_at": None,
    "last_learned_at": None,
}
LEARN_COOLDOWN_SECONDS = 6 * 3600
LEARN_WINDOW_DAYS = 30


def _now(value: datetime | None = None) -> datetime:
    return value or datetime.now(timezone.utc)


def _iso(value: datetime | None) -> str | None:
    return value.astimezone(timezone.utc).isoformat() if value else None


def _parse_time(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def load_policy(store, principal: str) -> dict:
    """读取用户的自适应配置；没有配置时保持关闭。"""

    row = store._connect().execute(
        "SELECT * FROM notification_adaptive WHERE principal = ?", (principal,)
    ).fetchone()
    if row is None:
        return {"principal": principal, **DEFAULT_POLICY}
    return {
        "principal": principal,
        "mode": row["mode"],
        "threshold": int(row["threshold"]),
        "min_threshold": int(row["min_threshold"]),
        "max_threshold": int(row["max_threshold"]),
        "daily_cap": int(row["daily_cap"]),
        "weekly_cap": int(row["weekly_cap"]),
        "version": int(row["version"]),
        "updated_at": row["updated_at"],
        "last_learned_at": row["last_learned_at"],
    }


def _int_field(body: dict, name: str) -> int:
    value = body.get(name)
    if not isinstance(value, int) or isinstance(value, bool):
        raise Invalid(f"{name} 必须是整数")
    return value


def save_policy(store, principal: str, body: dict, now: datetime | None = None) -> dict:
    """保存用户显式选择的自适应策略。

    ``expected_version`` 提供乐观并发；阈值与配额必须落在数据库约束内，且
    ``min_threshold <= threshold <= max_threshold``、``daily_cap <= weekly_cap``。
    """

    allowed = {
        "expected_version",
        "mode",
        "threshold",
        "min_threshold",
        "max_threshold",
        "daily_cap",
        "weekly_cap",
    }
    if not isinstance(body, dict) or set(body) != allowed:
        raise Invalid("自适应配置字段不完整")
    expected = _int_field(body, "expected_version")
    mode = body.get("mode")
    if mode not in ADAPTIVE_MODES:
        raise Invalid("mode 必须是 off、shadow 或 enforce")
    threshold = _int_field(body, "threshold")
    min_threshold = _int_field(body, "min_threshold")
    max_threshold = _int_field(body, "max_threshold")
    daily_cap = _int_field(body, "daily_cap")
    weekly_cap = _int_field(body, "weekly_cap")
    if not 0 <= min_threshold <= threshold <= max_threshold <= 100:
        raise Invalid("阈值必须满足 0 <= min_threshold <= threshold <= max_threshold <= 100")
    if not 1 <= daily_cap <= 50 or not 1 <= weekly_cap <= 200:
        raise Invalid("配额超出允许范围")
    if daily_cap > weekly_cap:
        raise Invalid("daily_cap 不能大于 weekly_cap")

    at = _now(now)
    with store.transaction():
        current = load_policy(store, principal)
        if current["version"] != expected:
            raise Conflict("自适应配置已变化，请刷新后重试")
        version = current["version"] + 1
        db = store._connect()
        db.execute(
            """
            INSERT INTO notification_adaptive(
                principal, mode, threshold, min_threshold, max_threshold,
                daily_cap, weekly_cap, version, updated_at, last_learned_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal) DO UPDATE SET
                mode = excluded.mode,
                threshold = excluded.threshold,
                min_threshold = excluded.min_threshold,
                max_threshold = excluded.max_threshold,
                daily_cap = excluded.daily_cap,
                weekly_cap = excluded.weekly_cap,
                version = excluded.version,
                updated_at = excluded.updated_at
            """,
            (
                principal,
                mode,
                threshold,
                min_threshold,
                max_threshold,
                daily_cap,
                weekly_cap,
                version,
                at.isoformat(),
                current["last_learned_at"],
            ),
        )
        db.execute(
            "INSERT INTO notification_adaptive_audit(principal, version, action, detail, created_at) "
            "VALUES (?, ?, 'save', ?, ?)",
            (
                principal,
                version,
                json.dumps(body, ensure_ascii=False, sort_keys=True),
                at.isoformat(),
            ),
        )
    return load_policy(store, principal)


def _zone(tz_name: str) -> ZoneInfo:
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("Asia/Shanghai")


def _window_start(now: datetime, tz_name: str, days: int) -> float:
    local = now.astimezone(_zone(tz_name))
    start = local.replace(hour=0, minute=0, second=0, microsecond=0) - timedelta(
        days=max(0, days - 1)
    )
    return start.astimezone(timezone.utc).timestamp()


def quota_counts(store, principal: str, now: datetime, tz_name: str = "Asia/Shanghai") -> dict:
    """统计已进入投递链路的条数；取消项不计入，未知结果仍计入已尝试。"""

    db = store._connect()
    daily = db.execute(
        "SELECT COUNT(*) FROM notification_queue WHERE principal = ? "
        "AND source_kind = 'mandate' AND adaptive_version NOT LIKE '%:bypass' "
        "AND created_at >= ? AND status <> 'cancelled'",
        (principal, _window_start(now, tz_name, 1)),
    ).fetchone()[0]
    weekly = db.execute(
        "SELECT COUNT(*) FROM notification_queue WHERE principal = ? "
        "AND source_kind = 'mandate' AND adaptive_version NOT LIKE '%:bypass' "
        "AND created_at >= ? AND status <> 'cancelled'",
        (principal, _window_start(now, tz_name, 7)),
    ).fetchone()[0]
    return {"daily": int(daily), "weekly": int(weekly)}


def evaluate_contact(store, mandate, revision, policy, candidate, at: datetime) -> dict:
    """评估一条 ``send_candidate`` 是否应被自适应策略降级。

    返回 ``action``：``off`` / ``bypass`` / ``shadow`` / ``send`` / ``suppress``。
    只有 ``suppress`` 会改变联系决定；``shadow`` 把同一判断写入审计字段。
    """

    config = load_policy(store, mandate.principal_id)
    if config["mode"] == "off":
        return {
            "action": "off",
            "reason": "adaptive_off",
            "mode": "off",
            "score": None,
            "threshold": None,
            "version": ADAPTIVE_VERSION,
            "counts": {},
            "detail": "自适应消推未开启",
        }
    if policy.mode not in SOFT_MODES:
        return {
            "action": "bypass",
            "reason": "contract_mode",
            "mode": config["mode"],
            "score": None,
            "threshold": config["threshold"],
            "version": ADAPTIVE_VERSION,
            "counts": {},
            "detail": "到期提醒/定时交付按用户约定执行，不进入自适应降级",
        }

    preview = SimpleNamespace(
        decision_id="preview",
        mandate_id=mandate.mandate_id,
        condition_key=candidate.condition_key,
        created_at=at,
        expires_at=candidate.expires_at,
    )
    scored = score_for(preview, mandate, revision, policy, store, at.timestamp())
    score = int(scored.get("score", 50))
    if scored.get("fallback"):
        # 打分失败时保持中性排序，但不能把它当成“低优先级”去拦截消息。
        return {
            "action": "bypass",
            "reason": "score_unavailable",
            "mode": config["mode"],
            "score": score,
            "threshold": config["threshold"],
            "version": ADAPTIVE_VERSION,
            "policy_version": config["version"],
            "counts": {},
            "detail": "优先级打分不可用，按原联系决定放行",
            "factors": scored.get("factors", {}),
        }
    preferences = store.get_notification_preferences(
        mandate.principal_id, mandate.instance_id
    )
    tz_name = preferences.timezone if preferences is not None else "Asia/Shanghai"
    counts = quota_counts(store, mandate.principal_id, at, tz_name)
    low = score < config["threshold"]
    over_daily = counts["daily"] >= config["daily_cap"]
    over_weekly = counts["weekly"] >= config["weekly_cap"]
    would = "suppress" if (low or over_daily or over_weekly) else "send"
    if low:
        reason = "low_priority"
        detail = (
            f"自适应阈值 {config['threshold']}，本条 {score} 分，"
            "按用户开启的智能节流暂不联系"
        )
    elif over_daily:
        reason = "daily_cap"
        detail = (
            f"今日已进入投递链路 {counts['daily']} 条，达到上限 {config['daily_cap']}，"
            "本条暂不联系"
        )
    elif over_weekly:
        reason = "weekly_cap"
        detail = (
            f"本周已进入投递链路 {counts['weekly']} 条，达到上限 {config['weekly_cap']}，"
            "本条暂不联系"
        )
    else:
        reason = "within_policy"
        detail = f"自适应阈值 {config['threshold']}，本条 {score} 分，允许联系"
    action = would if config["mode"] == "enforce" else "shadow"
    return {
        "action": action,
        "would": would,
        "reason": reason,
        "mode": config["mode"],
        "score": score,
        "threshold": config["threshold"],
        "version": ADAPTIVE_VERSION,
        "policy_version": config["version"],
        "counts": counts,
        "detail": detail,
        "factors": scored.get("factors", {}),
    }


def _feedback_from_row(row) -> dict:
    try:
        context = json.loads(row["context_json"])
    except (TypeError, ValueError):
        context = {}
    return {
        "feedback_id": row["feedback_id"],
        "principal": row["principal"],
        "decision_id": row["decision_id"],
        "channel": row["channel"],
        "event": row["event"],
        "value": row["value"],
        "context": context,
        "created_at": row["created_at"],
    }


def list_feedback(
    store,
    principal: str,
    *,
    since: datetime | None = None,
    limit: int = 200,
) -> list[dict]:
    size = max(1, min(int(limit), 1000))
    params: list = [principal]
    sql = "SELECT * FROM notification_feedback WHERE principal = ?"
    if since is not None:
        sql += " AND created_at >= ?"
        params.append(since.astimezone(timezone.utc).isoformat())
    sql += " ORDER BY created_at DESC, feedback_id DESC LIMIT ?"
    params.append(size)
    return [
        _feedback_from_row(row)
        for row in store._connect().execute(sql, params).fetchall()
    ]


def record_feedback(
    store, principal: str, body: dict, now: datetime | None = None
) -> dict:
    """记录阅读/点击/有用/无用/静音等反馈，并触发一次有界在线学习。"""

    allowed = {"decision_id", "channel", "event", "value", "context"}
    if not isinstance(body, dict) or set(body) != allowed:
        raise Invalid("反馈字段不完整")
    decision_id = body.get("decision_id")
    channel = body.get("channel")
    event = body.get("event")
    value = body.get("value", "")
    context = body.get("context", {})
    if not isinstance(decision_id, str) or not decision_id.startswith("DEC_"):
        raise Invalid("decision_id 无效")
    if not isinstance(channel, str) or not channel.strip() or len(channel) > 40:
        raise Invalid("channel 无效")
    if event not in FEEDBACK_EVENTS:
        raise Invalid("不支持的反馈事件")
    if not isinstance(value, str) or len(value) > 200:
        raise Invalid("value 无效")
    if not isinstance(context, dict):
        raise Invalid("context 必须是对象")
    at = _now(now)
    with store.transaction():
        owner = store._connect().execute(
            "SELECT m.principal_id FROM contact_decisions d "
            "JOIN mandates m ON m.mandate_id = d.mandate_id "
            "WHERE d.decision_id = ?",
            (decision_id,),
        ).fetchone()
        if owner is None or owner[0] != principal:
            raise Invalid("联系记录不属于当前用户")
        feedback_id = "FB_" + uuid.uuid4().hex
        store._connect().execute(
            "INSERT INTO notification_feedback("
            "feedback_id, principal, decision_id, channel, event, value, context_json, created_at"
            ") VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                feedback_id,
                principal,
                decision_id,
                channel.strip(),
                event,
                value,
                json.dumps(context, ensure_ascii=False, sort_keys=True),
                at.isoformat(),
            ),
        )
        learning = learn(store, principal, at)
    return {
        "feedback": {
            "feedback_id": feedback_id,
            "decision_id": decision_id,
            "channel": channel.strip(),
            "event": event,
            "value": value,
            "context": context,
            "created_at": at.isoformat(),
        },
        "learning": learning,
    }


def learn(store, principal: str, now: datetime | None = None) -> dict:
    """有界在线学习：只小步调整阈值与配额，任何异常都不扩大发送。

    - 负反馈足够多时提高阈值、降低配额；
    - 只有正向反馈且无负反馈时小幅降低阈值、提高配额；
    - 6 小时内最多学习一次，30 天滚动窗口，结果写入审计。
    """

    at = _now(now)
    config = load_policy(store, principal)
    if config["mode"] == "off":
        return {"changed": False, "reason": "adaptive_off", "policy": config}
    last = _parse_time(config.get("last_learned_at"))
    if last is not None and at - last < timedelta(seconds=LEARN_COOLDOWN_SECONDS):
        return {"changed": False, "reason": "cooldown", "policy": config}
    since = at - timedelta(days=LEARN_WINDOW_DAYS)
    items = list_feedback(store, principal, since=since, limit=1000)
    if len(items) < 5:
        return {"changed": False, "reason": "insufficient_feedback", "policy": config}

    positive = sum(1 for item in items if item["event"] in POSITIVE_EVENTS)
    negative = sum(1 for item in items if item["event"] in NEGATIVE_EVENTS)
    threshold = config["threshold"]
    daily_cap = config["daily_cap"]
    weekly_cap = config["weekly_cap"]
    delta = 0
    if negative >= 3 and negative >= positive:
        delta = 5
    elif positive >= 5 and negative == 0:
        delta = -5
    if delta:
        threshold = max(
            config["min_threshold"],
            min(config["max_threshold"], threshold + delta),
        )
    cap_delta = 0
    if negative >= 3:
        cap_delta = -2
    elif positive >= 10 and negative == 0:
        cap_delta = 2
    if cap_delta:
        daily_cap = max(1, min(50, daily_cap + cap_delta))
        weekly_cap = max(daily_cap, min(200, weekly_cap + cap_delta * 2))

    changed = (
        threshold != config["threshold"]
        or daily_cap != config["daily_cap"]
        or weekly_cap != config["weekly_cap"]
    )
    version = config["version"]
    if changed:
        version += 1
    db = store._connect()
    db.execute(
        "UPDATE notification_adaptive SET threshold = ?, daily_cap = ?, weekly_cap = ?, "
        "version = ?, updated_at = ?, last_learned_at = ? WHERE principal = ?",
        (
            threshold,
            daily_cap,
            weekly_cap,
            version,
            at.isoformat(),
            at.isoformat(),
            principal,
        ),
    )
    detail = {
        "positive": positive,
        "negative": negative,
        "before": {
            "threshold": config["threshold"],
            "daily_cap": config["daily_cap"],
            "weekly_cap": config["weekly_cap"],
        },
        "after": {
            "threshold": threshold,
            "daily_cap": daily_cap,
            "weekly_cap": weekly_cap,
        },
    }
    db.execute(
        "INSERT INTO notification_adaptive_audit(principal, version, action, detail, created_at) "
        "VALUES (?, ?, 'learn', ?, ?)",
        (
            principal,
            version,
            json.dumps(detail, ensure_ascii=False, sort_keys=True),
            at.isoformat(),
        ),
    )
    return {
        "changed": changed,
        "reason": "learned" if changed else "no_change",
        "policy": load_policy(store, principal),
        "detail": detail,
    }


def list_audit(store, principal: str, *, limit: int = 50) -> list[dict]:
    size = max(1, min(int(limit), 200))
    rows = store._connect().execute(
        "SELECT * FROM notification_adaptive_audit WHERE principal = ? "
        "ORDER BY created_at DESC, id DESC LIMIT ?",
        (principal, size),
    ).fetchall()
    return [
        {
            "version": row["version"],
            "action": row["action"],
            "detail": json.loads(row["detail"]) if row["detail"] else {},
            "created_at": row["created_at"],
        }
        for row in rows
    ]
