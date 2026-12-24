"""通知频率与反馈的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Adaptive(SQLiteQueries):
    def policy(self, principal) -> Record | None:
        return self._one("SELECT * FROM notification_adaptive WHERE principal = ?", (principal,))

    def save_policy(
        self, *, principal, mode, threshold, min_threshold, max_threshold, daily_cap, weekly_cap, version,
        updated_at, last_learned_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO notification_adaptive( principal, mode, threshold, min_threshold, max_threshold,
            daily_cap, weekly_cap, version, updated_at, last_learned_at )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal) DO UPDATE
            SET mode = excluded.mode, threshold = excluded.threshold, min_threshold = excluded.min_threshold,
            max_threshold = excluded.max_threshold, daily_cap = excluded.daily_cap, weekly_cap =
            excluded.weekly_cap, version = excluded.version, updated_at = excluded.updated_at
            """,
            (
                principal, mode, threshold, min_threshold, max_threshold, daily_cap,
                weekly_cap, version, updated_at, last_learned_at,
            ),
        )

    def audit(self, principal, version, detail, created_at) -> int:
        return self._write(
            """
            INSERT INTO notification_adaptive_audit(principal, version, action, detail, created_at)
            VALUES (?, ?, 'save', ?, ?)
            """,
            (principal, version, detail, created_at),
        )

    def quota_count(self, principal, created_at) -> Record | None:
        return self._one(
            """
            SELECT COUNT(*)
            FROM notification_queue
            WHERE principal = ? AND source_kind = 'mandate' AND adaptive_version NOT LIKE '%:bypass' AND
            created_at >= ? AND status <> 'cancelled'
            """,
            (principal, created_at),
        )

    def owner(self, decision_id) -> Record | None:
        return self._one(
            """
            SELECT m.principal_id
            FROM contact_decisions d
            JOIN mandates m ON m.mandate_id = d.mandate_id
            WHERE d.decision_id = ?
            """,
            (decision_id,),
        )

    def feedback(
        self, *, feedback_id, principal, decision_id, channel, event, value, context_json, created_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO notification_feedback(feedback_id, principal, decision_id, channel, event, value,
            context_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (feedback_id, principal, decision_id, channel, event, value, context_json, created_at),
        )

    def learn(
        self, *, threshold, daily_cap, weekly_cap, version, updated_at, last_learned_at, principal,
    ) -> int:
        return self._write(
            """
            UPDATE notification_adaptive
            SET threshold = ?, daily_cap = ?, weekly_cap = ?, version = ?, updated_at = ?, last_learned_at = ?
            WHERE principal = ?
            """,
            (threshold, daily_cap, weekly_cap, version, updated_at, last_learned_at, principal),
        )

    def audit_learning(self, principal, version, detail, created_at) -> int:
        return self._write(
            """
            INSERT INTO notification_adaptive_audit(principal, version, action, detail, created_at)
            VALUES (?, ?, 'learn', ?, ?)
            """,
            (principal, version, detail, created_at),
        )

    def history(self, principal, size) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM notification_adaptive_audit
            WHERE principal = ?
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            """,
            (principal, size),
        )

    def recent(self, principal: str, since: str | None, limit: int) -> list[Record]:
        sql = "SELECT * FROM notification_feedback WHERE principal=?"
        params = [principal]
        if since is not None:
            sql += " AND created_at>=?"
            params.append(since)
        return self._all(sql + " ORDER BY created_at DESC, feedback_id DESC LIMIT ?", (*params, limit))
