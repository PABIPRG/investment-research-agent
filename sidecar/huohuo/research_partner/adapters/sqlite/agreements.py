"""来源约定的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Agreements(SQLiteQueries):
    def latest(self, principal, target) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM data_source_agreements
            WHERE principal=? AND target=?
            ORDER BY version DESC
            LIMIT 1
            """,
            (principal, target),
        )

    def append(
        self, *, principal, target, version, business_key, epoch, bindings, operation_id, created_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_agreements (principal, target, version, business_key, epoch, bindings,
            operation_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (principal, target, version, business_key, epoch, bindings, operation_id, created_at),
        )

    def signer(self) -> Record | None:
        return self._one("SELECT secret FROM data_source_signer WHERE id=1")

    def tracked(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT a.target, a.bindings
            FROM data_source_agreements a
            JOIN mandates m ON m.principal_id=a.principal AND 'mandate/' || m.mandate_id=a.target
            WHERE a.principal=? AND m.status='tracking' AND a.version=(SELECT max(v.version)
            FROM data_source_agreements v
            WHERE v.principal=a.principal AND v.target=a.target)
            """,
            (principal,),
        )

    def waiting_count(self, principal_id) -> Record | None:
        return self._one(
            """
            SELECT count(*)
            FROM mandates m
            JOIN mandate_revisions r ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision
            WHERE m.principal_id=? AND m.status='tracking' AND COALESCE(json_extract(r.contact_policy_json,
            '$.mode'),'condition') != 'due_reminder'
            """,
            (principal_id,),
        )

    def active_mandates(self, principal: str, mandate_id: str | None) -> Iterator[Record]:
        sql = """
            SELECT m.mandate_id, m.status, m.current_revision, coalesce(g.generation,0) AS generation,
                   r.goal, r.scope_json, r.basis_json, r.contact_policy_json
              FROM mandates m JOIN mandate_revisions r
                ON r.mandate_id=m.mandate_id AND r.revision=m.current_revision
              LEFT JOIN mandate_generation g ON g.mandate_id=m.mandate_id
             WHERE m.principal_id=? AND m.status IN ('tracking','paused')
        """
        params = [principal]
        if mandate_id is not None:
            sql += " AND m.mandate_id=?"
            params.append(mandate_id)
        return self._rows(sql + " ORDER BY m.created_at, m.mandate_id", params)
