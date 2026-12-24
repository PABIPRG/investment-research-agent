"""持仓风险的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Risk(SQLiteQueries):
    def bindings(self, principal) -> Iterator[Record]:
        return self._rows(
            "SELECT * FROM position_risk_bindings WHERE principal=? ORDER BY ticker,kind",
            (principal,),
        )

    def binding(self, mandate_id) -> Record | None:
        return self._one("SELECT * FROM position_risk_bindings WHERE mandate_id=?", (mandate_id,))

    def principals(self) -> Iterator[Record]:
        return self._rows("SELECT DISTINCT principal FROM position_risk_bindings WHERE alive=1")

    def save(
        self, *, principal, ticker, kind, config_key, mandate_id, basis_cost, resolved_price, generation,
        alive,
    ) -> int:
        return self._write(
            """
            INSERT INTO position_risk_bindings (principal, ticker, kind, config_key, mandate_id, basis_cost,
            resolved_price, generation, alive)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, ticker, kind) DO UPDATE
            SET config_key=excluded.config_key, mandate_id=excluded.mandate_id, basis_cost=excluded.basis_cost,
            resolved_price=excluded.resolved_price, generation=excluded.generation, alive=excluded.alive
            """,
            (
                principal, ticker, kind, config_key, mandate_id, basis_cost, resolved_price,
                generation, alive,
            ),
        )

    def deactivate(self, principal, ticker, kind) -> int:
        return self._write(
            """
            UPDATE position_risk_bindings
            SET alive=0
            WHERE principal=? AND ticker=? AND kind=?
            """,
            (principal, ticker, kind),
        )

    def consumed(self, mandate_id, exclude, decision_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM contact_decisions
            WHERE mandate_id=? AND decision='send' AND (? IS NULL OR decision_id!=?)
            LIMIT 1
            """,
            (mandate_id, exclude, decision_id),
        )

    def decisions(self, principal_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT d.job_id, d.decision_id, d.created_at, d.detail, d.mandate_id, r.basis_json
            FROM contact_decisions d
            JOIN mandates m USING(mandate_id)
            JOIN mandate_revisions r ON r.mandate_id=d.mandate_id AND r.revision=d.mandate_revision
            WHERE m.principal_id=? AND d.decision='send' AND json_extract(r.basis_json,'$.position_risk') IS
            NOT NULL
            ORDER BY d.created_at DESC
            LIMIT 100
            """,
            (principal_id,),
        )
