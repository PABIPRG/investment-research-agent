"""来源检查与补查的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator, Sequence
import json

from ...repositories.records import Record
from .base import SQLiteQueries


class Discovery(SQLiteQueries):
    def pending_event(self, event_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM event_inbox WHERE event_id=? AND status='pending'",
            (event_id,),
        )

    def index_recovered(self, now, principal, scope_key) -> int:
        return self._write(
            """
            UPDATE source_checks SET status='ok', detail='已核对更新的指数行情', checked_at=?
            WHERE principal=? AND scope_key=?
            """,
            (now, principal, scope_key),
        )

    def index_conflict(self, principal, scope_key, now) -> int:
        return self._write(
            """
            INSERT INTO source_checks VALUES(?,?,?,'conflict','同一时间的指数点位有冲突，等待新行情')
            ON CONFLICT(principal,scope_key) DO UPDATE SET status=excluded.status,detail=excluded.detail
            """,
            (principal, scope_key, now),
        )

    def discard_target_leases(self, principal, target) -> int:
        return self._write(
            "DELETE FROM data_source_check_leases WHERE principal=? AND target=?",
            (principal, target),
        )

    def clear_recheck(self, principal, target) -> int:
        return self._write(
            "DELETE FROM data_source_rechecks WHERE principal=? AND target=?",
            (principal, target),
        )

    def request_recheck(self, principal, target) -> int:
        return self._write(
            "INSERT OR IGNORE INTO data_source_rechecks (principal, target) VALUES (?,?)",
            (principal, target),
        )

    def checked_at(self, principal, scope_key) -> Record | None:
        return self._one(
            "SELECT checked_at FROM source_checks WHERE principal=? AND scope_key=?",
            (principal, scope_key),
        )

    def needs_recheck(self, principal, target) -> Record | None:
        return self._one(
            "SELECT 1 FROM data_source_rechecks WHERE principal=? AND target=?",
            (principal, target),
        )

    def has_lease(self, principal, target, expires_at) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM data_source_check_leases
            WHERE principal=? AND target=? AND expires_at>?
            """,
            (principal, target, expires_at),
        )

    def reserve(self, principal, target, scope_key, lease, expires_at) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO data_source_check_leases (principal, target, scope_key, lease, expires_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, target, scope_key, lease, expires_at),
        )

    def pending_replacement(self, principal, scope_key, content_version, mandate_id) -> Record | None:
        return self._one(
            """
            SELECT h.event_id
            FROM source_heads h
            WHERE h.principal=? AND h.scope_key=? AND h.content_version=? AND NOT EXISTS ( SELECT 1
            FROM research_jobs j
            JOIN research_job_results r USING(job_id)
            WHERE j.mandate_id=? AND j.trigger_event_id=h.event_id AND r.stale=0)
            """,
            (principal, scope_key, content_version, mandate_id),
        )

    def superseded_executions(self, principal, target, scope_key, trigger_event_id) -> list[Record]:
        return self._all(
            """
            SELECT x.execution_id
            FROM data_source_job_bindings b
            JOIN research_jobs j USING(job_id)
            JOIN execution_jobs x USING(job_id)
            JOIN executions e ON e.id=x.execution_id
            WHERE b.principal=? AND b.target=? AND b.scope_key=? AND j.trigger_event_id GLOB 'SRC_*' AND
            j.trigger_event_id!=? AND e.status IN ('queued','running')
            """,
            (principal, target, scope_key, trigger_event_id),
        )

    def latest_observation(self, principal, scope_key) -> Record | None:
        return self._one(
            "SELECT latest_at FROM data_source_observations WHERE principal=? AND scope_key=?",
            (principal, scope_key),
        )

    def record_observation(self, principal, scope_key, latest_at, proof_json) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO data_source_observations (principal, scope_key, latest_at, proof_json)
            VALUES (?, ?, ?, ?)
            """,
            (principal, scope_key, latest_at, proof_json),
        )

    def lease_current(self, principal, target, lease, expires_at) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM data_source_check_leases
            WHERE principal=? AND target=? AND lease=? AND expires_at>?
            """,
            (principal, target, lease, expires_at),
        )

    def release(self, lease) -> int:
        return self._write("DELETE FROM data_source_check_leases WHERE lease=?", (lease,))

    def mark_checked(self, principal, scope_key, checked_at, status, detail) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO source_checks (principal, scope_key, checked_at, status, detail)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, scope_key, checked_at, status, detail),
        )

    def active_leases(self, principal, target, expires_at) -> Iterator[Record]:
        return self._rows(
            """
            SELECT lease
            FROM data_source_check_leases
            WHERE principal=? AND target=? AND expires_at>?
            """,
            (principal, target, expires_at),
        )

    def checks(self, principal: str, scope_keys: Sequence[str]) -> list[Record]:
        if not scope_keys:
            return []
        return self._all(
            "SELECT * FROM source_checks WHERE principal=? AND scope_key IN (SELECT value FROM json_each(?))",
            (principal, json.dumps(list(scope_keys))),
        )

    def check(self, principal, scope_key) -> Record | None:
        return self._one(
            "SELECT * FROM source_checks WHERE principal=? AND scope_key=?",
            (principal, scope_key),
        )

    def tracked(self) -> list[Record]:
        return self._all(
            """
            SELECT DISTINCT m.mandate_id, m.principal_id, r.scope_json, r.contact_policy_json
            FROM mandates m
            JOIN mandate_revisions r ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision
            WHERE m.status='tracking'
            """,
        )

    def calendar_unavailable(self, principal, scope_key, checked_at) -> int:
        return self._write(
            """
            INSERT INTO source_checks (principal, scope_key, checked_at, status, detail)
            VALUES (?, ?, ?,'unavailable','交易日历不可用，暂缓报价检查')
            ON CONFLICT(principal, scope_key) DO UPDATE
            SET checked_at=excluded.checked_at, status=excluded.status, detail=excluded.detail
            """,
            (principal, scope_key, checked_at),
        )

    def begin(self, principal, scope_key, checked_at) -> int:
        return self._write(
            """
            INSERT INTO source_checks (principal, scope_key, checked_at, status, detail)
            VALUES (?, ?, ?,'collecting','正在读取来源')
            ON CONFLICT(principal, scope_key) DO UPDATE
            SET checked_at=excluded.checked_at,
                status=CASE WHEN status='conflict' THEN status ELSE excluded.status END,
                detail=CASE WHEN status='conflict' THEN detail ELSE excluded.detail END
            """,
            (principal, scope_key, checked_at),
        )

    def finish(self, status, detail, principal, scope_key, checked_at) -> int:
        return self._write(
            """UPDATE source_checks SET status=?,detail=? WHERE principal=? AND scope_key=?
               AND status!='conflict' AND checked_at=?""",
            (status, detail, principal, scope_key, checked_at),
        )
