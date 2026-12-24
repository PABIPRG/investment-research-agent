"""低吸后观察的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Watches(SQLiteQueries):
    def decision_inputs(self, principal, source_decision_id) -> Record | None:
        return self._one(
            """
            SELECT w.*, d.job_id, x.execution_id, e.current_attempt, b.scope_key
            FROM t_trade_watch w
            JOIN contact_decisions d ON d.decision_id=w.source_decision_id AND d.mandate_id=w.source_mandate_id
            AND d.mandate_revision=w.source_revision
            JOIN execution_jobs x ON x.job_id=d.job_id AND x.mandate_id=w.source_mandate_id
            JOIN executions e ON e.id=x.execution_id AND e.principal=w.principal
            JOIN data_source_job_bindings b ON b.job_id=x.job_id AND b.principal=w.principal AND
            b.target='mandate/' || w.source_mandate_id
            WHERE w.principal=? AND w.source_decision_id=? AND d.condition_result='met'
            """,
            (principal, source_decision_id),
        )

    def source_decision(self, execution_id, principal) -> Record | None:
        return self._one(
            """
            SELECT w.source_decision_id
            FROM execution_jobs x
            JOIN t_trade_watch w USING(mandate_id)
            WHERE x.execution_id=? AND w.principal=?
            """,
            (execution_id, principal),
        )

    def for_execution(self, execution_id, principal) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM execution_jobs x
            JOIN t_trade_watch w USING(mandate_id)
            WHERE x.execution_id=? AND w.principal=?
            """,
            (execution_id, principal),
        )

    def owned(self, watch_id, principal) -> Record | None:
        return self._one(
            "SELECT * FROM t_trade_watch WHERE watch_id=? AND principal=?",
            (watch_id, principal),
        )

    def find(self, watch_id) -> Record | None:
        return self._one("SELECT * FROM t_trade_watch WHERE watch_id=?", (watch_id,))

    def active_for_source(self, source_mandate_id, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM t_trade_watch
            WHERE source_mandate_id=? AND principal=? AND status IN ('armed','triggered')
            """,
            (source_mandate_id, principal),
        )

    def active(self) -> list[Record]:
        return self._all("SELECT * FROM t_trade_watch WHERE status IN ('armed','triggered')")

    def for_mandate(self, principal, mandate_id) -> Record | None:
        return self._one(
            "SELECT * FROM t_trade_watch WHERE principal=? AND mandate_id=?",
            (principal, mandate_id),
        )

    def details(self, mandate_id, principal) -> Record | None:
        return self._one(
            "SELECT * FROM t_trade_watch WHERE mandate_id=? AND principal=?",
            (mandate_id, principal),
        )

    def for_source(self, source_mandate_id, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM t_trade_watch
            WHERE source_mandate_id=? AND principal=?
            ORDER BY created_at DESC, rowid DESC
            LIMIT 5
            """,
            (source_mandate_id, principal),
        )

    def seen(self, source_decision_id) -> Record | None:
        return self._one("SELECT 1 FROM t_trade_watch WHERE source_decision_id=?", (source_decision_id,))

    def active_count(self, principal) -> Record | None:
        return self._one(
            """
            SELECT count(*)
            FROM t_trade_watch
            WHERE principal=? AND status IN ('armed','triggered')
            """,
            (principal,),
        )

    def arm(
        self, *, watch_id, principal, source_mandate_id, source_revision, source_decision_id, mandate_id,
        ticker, name, reference_price, surge_percent, target_price, quantity, base_quantity, holding_status,
        same_day_eligible, suggested_quantity, window_end, window_basis, created_at, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO t_trade_watch(watch_id, principal, source_mandate_id, source_revision,
            source_decision_id, mandate_id, ticker, name, reference_price, surge_percent, target_price,
            quantity, base_quantity, holding_status, same_day_eligible, suggested_quantity, window_end,
            window_basis, status, detail, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,'armed','', ?, ?)
            """,
            (
                watch_id, principal, source_mandate_id, source_revision, source_decision_id,
                mandate_id, ticker, name, reference_price, surge_percent, target_price,
                quantity, base_quantity, holding_status, same_day_eligible,
                suggested_quantity, window_end, window_basis, created_at, updated_at,
            ),
        )

    def record_failure(
        self, *, watch_id, principal, source_mandate_id, source_revision, source_decision_id, ticker, name,
        reference_price, surge_percent, quantity, suggested_quantity, window_end, window_basis, detail,
        created_at, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO t_trade_watch(watch_id, principal, source_mandate_id, source_revision,
            source_decision_id, mandate_id, ticker, name, reference_price, surge_percent, target_price,
            quantity, base_quantity, holding_status, same_day_eligible, suggested_quantity, window_end,
            window_basis, status, detail, created_at, updated_at)
            VALUES(?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, ?, NULL,'unavailable', 0, ?, ?, ?,'failed', ?, ?, ?)
            """,
            (
                watch_id, principal, source_mandate_id, source_revision, source_decision_id,
                ticker, name, reference_price, surge_percent, quantity, suggested_quantity,
                window_end, window_basis, detail, created_at, updated_at,
            ),
        )

    def trigger(self, now, updated_at, mandate_id) -> int:
        return self._write(
            """
            UPDATE t_trade_watch
            SET status='triggered', triggered_at=COALESCE(triggered_at, ?), updated_at=?
            WHERE mandate_id=? AND status='armed'
            """,
            (now, updated_at, mandate_id),
        )

    def close(self, status, detail, updated_at, watch_id) -> int:
        return self._write(
            "UPDATE t_trade_watch SET status=?,detail=?,updated_at=? WHERE watch_id=?",
            (status, detail, updated_at, watch_id),
        )

    def low_buys(self, principal_id) -> list[Record]:
        return self._all(
            """
            SELECT m.mandate_id, m.current_revision, r.basis_json
            FROM mandates m
            JOIN mandate_revisions r ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision
            WHERE m.principal_id=? AND m.status='tracking'
            """,
            (principal_id,),
        )
