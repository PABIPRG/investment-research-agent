"""旧策略升级的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


_BACKGROUND = "legacy_strategy_background_jobs"
_PLANNER = "legacy_strategy_planner_jobs"


class Legacy(SQLiteQueries):
    def upgraded(self) -> Record | None:
        return self._one("SELECT 1 FROM meta WHERE key='strategy_core_upgrade_v1'")

    def schedules(self) -> list[Record]:
        return self._all("SELECT * FROM legacy_strategy_schedules")

    def confirmations(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT payload, result
            FROM strategy_previews
            WHERE principal=? AND action='schedule' AND status='committed'
            """,
            (principal,),
        )

    def reschedule(self, next_due_at, mandate_id, revision) -> int:
        return self._write(
            "UPDATE mandate_schedules SET next_due_at=? WHERE mandate_id=? AND revision=?",
            (next_due_at, mandate_id, revision),
        )

    def attach_execution(self, execution_id, run_id) -> int:
        return self._write("UPDATE strategy_runs SET execution_id=? WHERE id=?", (execution_id, run_id))

    def interrupt_execution(self, identifier) -> int:
        return self._write(
            "UPDATE executions SET status='interrupted',revision=revision+1 WHERE id=?",
            (identifier,),
        )

    def interrupt_attempt(self, lease_until, attempt_id) -> int:
        return self._write(
            "UPDATE attempts SET status='interrupted',lease_until=? WHERE id=?",
            (lease_until, attempt_id),
        )

    def interrupt_previews(self) -> int:
        return self._write(
            """
            UPDATE strategy_previews
            SET status='interrupted'
            WHERE action='schedule' AND status='pending'
            """,
        )

    def mark_upgraded(self) -> int:
        return self._write(
            "INSERT INTO meta (key, value) VALUES ('strategy_core_upgrade_v1','completed')",
        )

    def tasks(self, principal: str, revision: int, candidate: bool) -> list[Record]:
        table = _PLANNER if candidate else _BACKGROUND
        return self._all(f"SELECT * FROM {table} WHERE principal=? AND revision=?", (principal, revision))

    def unmigrated(self, principal: str, candidates: bool) -> list[Record]:
        table = _PLANNER if candidates else _BACKGROUND
        return self._all(
            f"""SELECT * FROM {table} WHERE principal=? AND id NOT IN (
                 SELECT json_extract(checkpoint_json,'$.legacy_id')
                 FROM research_jobs JOIN execution_jobs USING(job_id)
                 WHERE json_extract(checkpoint_json,'$.legacy_id') IS NOT NULL
                 ) ORDER BY created_at DESC LIMIT 30""",
            (principal,),
        )

    def freeze(self) -> None:
        for table in ("legacy_strategy_schedules", _BACKGROUND, _PLANNER):
            for action in ("INSERT", "UPDATE", "DELETE"):
                self._write(
                    f"""CREATE TRIGGER IF NOT EXISTS freeze_{table}_{action}
                        BEFORE {action} ON {table}
                        BEGIN SELECT RAISE(ABORT,'legacy strategy archive is read only'); END"""
                )
