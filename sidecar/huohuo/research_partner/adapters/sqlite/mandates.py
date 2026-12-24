"""委托状态的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Mandates(SQLiteQueries):
    def message_receipts(self, principal, instance, session_id, message_ref) -> list[Record]:
        return self._all(
            """
            SELECT e.* FROM entity_mandate_receipts e
            JOIN mandates m ON m.mandate_id=e.mandate_id AND m.principal_id=e.principal
            WHERE m.principal_id=? AND m.instance_id=? AND m.source_session_id=? AND m.source_message_ref=?
            """,
            (principal, instance, session_id, message_ref),
        )

    def reset_baseline(self, mandate_id) -> int:
        return self._write(
            "UPDATE mandate_progress SET baseline_json='{}' WHERE mandate_id=?",
            (mandate_id,),
        )

    def baseline(self, mandate_id) -> Record | None:
        return self._one("SELECT baseline_json FROM mandate_progress WHERE mandate_id=?", (mandate_id,))

    def baseline_execution(self, mandate_id) -> Record | None:
        return self._one(
            """
            SELECT json_extract(baseline_json,'$.execution_id')
            FROM mandate_progress
            WHERE mandate_id=?
            """,
            (mandate_id,),
        )

    def revision_baseline(self, mandate_id, mandate_revision) -> Record | None:
        return self._one(
            """
            SELECT baseline_json
            FROM mandate_progress
            WHERE mandate_id=? AND mandate_revision=?
            """,
            (mandate_id, mandate_revision),
        )

    def increment_generation(self, mandate_id) -> int:
        return self._write(
            "UPDATE mandate_generation SET generation=generation+1 WHERE mandate_id=?",
            (mandate_id,),
        )

    def generation(self, mandate_id) -> Record | None:
        return self._one("SELECT generation FROM mandate_generation WHERE mandate_id=?", (mandate_id,))

    def creation(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM entity_mandate_receipts WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def save_creation(self, principal, request_key, fingerprint, mandate_id) -> int:
        return self._write(
            """
            INSERT INTO entity_mandate_receipts (principal, request_key, fingerprint, mandate_id)
            VALUES (?, ?, ?, ?)
            """,
            (principal, request_key, fingerprint, mandate_id),
        )

    def ensure_generation(self, mandate_id) -> int:
        return self._write(
            "INSERT OR IGNORE INTO mandate_generation (mandate_id, generation) VALUES (?,0)",
            (mandate_id,),
        )

    def latest_baseline(self, mandate_id) -> Record | None:
        return self._one(
            """
            SELECT p.baseline_json, j.mandate_revision
            FROM mandate_progress p
            LEFT JOIN research_job_results r ON r.result_id=p.last_result_id
            LEFT JOIN research_jobs j ON j.job_id=r.job_id
            WHERE p.mandate_id=?
            """,
            (mandate_id,),
        )

    def control(self, principal, key) -> Record | None:
        return self._one("SELECT * FROM mandate_controls WHERE principal=? AND key=?", (principal, key))

    def save_control(self, principal, key, fingerprint, receipt) -> int:
        return self._write(
            """
            INSERT INTO mandate_controls (principal, key, fingerprint, receipt)
            VALUES (?, ?, ?, ?)
            """,
            (principal, key, fingerprint, receipt),
        )

    def has_baseline(self, mandate_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM mandate_progress WHERE mandate_id=? AND baseline_json!='{}'",
            (mandate_id,),
        )

    def save_progress(
        self, mandate_id, mandate_revision, baseline_json, last_checked_at, last_result_id, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO mandate_progress(mandate_id, mandate_revision, baseline_json, last_checked_at,
            last_result_id, updated_at)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(mandate_id) DO UPDATE
            SET mandate_revision=excluded.mandate_revision, baseline_json=excluded.baseline_json,
            last_checked_at=excluded.last_checked_at, last_result_id=excluded.last_result_id,
            updated_at=excluded.updated_at
            """,
            (mandate_id, mandate_revision, baseline_json, last_checked_at, last_result_id, updated_at),
        )

    def subjects(self, mandate_id, revision) -> list[Record]:
        return self._all(
            "SELECT entity_id FROM mandate_subjects WHERE mandate_id = ? AND revision = ?",
            (mandate_id, revision),
        )

    def init_generation(self, mandate_id) -> int:
        return self._write(
            "INSERT INTO mandate_generation (mandate_id, generation) VALUES (?,0)",
            (mandate_id,),
        )

    def workflow(self, principal, kind) -> Record | None:
        return self._one(
            """
            SELECT m.*
            FROM mandate_workflows w
            JOIN mandates m USING(mandate_id)
            WHERE w.principal=? AND w.kind=?
            """,
            (principal, kind),
        )

    def save_workflow(self, principal, kind, mandate_id) -> int:
        return self._write(
            "INSERT INTO mandate_workflows (principal, kind, mandate_id) VALUES (?,?,?)",
            (principal, kind, mandate_id),
        )

    def status(self, mandate_id) -> Record | None:
        return self._one("SELECT status,current_revision FROM mandates WHERE mandate_id=?", (mandate_id,))
