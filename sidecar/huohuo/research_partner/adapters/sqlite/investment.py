"""投资事实的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Investment(SQLiteQueries):
    def collection(self, principal, mandate_id) -> Record | None:
        return self._one(
            "SELECT * FROM investment_collections WHERE principal=? AND mandate_id=?",
            (principal, mandate_id),
        )

    def receipt(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM investment_receipts WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def bind_collection(self, principal, mandate_id, collection, mode, bound_version, members) -> int:
        return self._write(
            """
            INSERT INTO investment_collections (principal, mandate_id, collection, mode, bound_version,
            members)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, mandate_id) DO UPDATE
            SET collection=excluded.collection, mode=excluded.mode, bound_version=excluded.bound_version,
            members=excluded.members
            """,
            (principal, mandate_id, collection, mode, bound_version, members),
        )

    def save_receipt(self, principal, request_key, fingerprint, receipt) -> int:
        return self._write(
            """
            INSERT INTO investment_receipts (principal, request_key, fingerprint, receipt)
            VALUES (?, ?, ?, ?)
            """,
            (principal, request_key, fingerprint, receipt),
        )

    def capture(self, principal, execution_id, version, collection, mode, members) -> int:
        return self._write(
            """
            INSERT INTO investment_run_facts (principal, execution_id, version, collection, mode, members)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (principal, execution_id, version, collection, mode, members),
        )

    def pending(self) -> list[Record]:
        return self._all("SELECT * FROM investment_outbox WHERE published=0")

    def mark_published(self, event_id) -> int:
        return self._write("UPDATE investment_outbox SET published=1 WHERE event_id=?", (event_id,))

    def facts(self, principal) -> Record | None:
        return self._one("SELECT * FROM investment_facts WHERE principal=?", (principal,))

    def version(self, principal, version) -> Record | None:
        return self._one(
            "SELECT * FROM investment_versions WHERE principal=? AND version=?",
            (principal, version),
        )

    def add_preview(self, principal, preview_id, version, command, payload, result) -> int:
        return self._write(
            """
            INSERT INTO investment_previews (principal, preview_id, version, command, payload, result)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (principal, preview_id, version, command, payload, result),
        )

    def preview(self, principal, preview_id) -> Record | None:
        return self._one(
            "SELECT * FROM investment_previews WHERE principal=? AND preview_id=?",
            (principal, preview_id),
        )

    def receipt_body(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT receipt FROM investment_receipts WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def save_facts(self, principal, version, document, updated_at) -> int:
        return self._write(
            """
            INSERT INTO investment_facts (principal, version, document, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(principal) DO UPDATE
            SET version=excluded.version, document=excluded.document, updated_at=excluded.updated_at
            """,
            (principal, version, document, updated_at),
        )

    def save_version(self, principal, version, document, recorded_at) -> int:
        return self._write(
            """
            INSERT INTO investment_versions (principal, version, document, recorded_at)
            VALUES (?, ?, ?, ?)
            """,
            (principal, version, document, recorded_at),
        )

    def audit(self, principal, version, command, payload, recorded_at) -> int:
        return self._write(
            """
            INSERT INTO investment_audit (principal, version, command, payload, recorded_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, version, command, payload, recorded_at),
        )

    def publish(self, event_id, principal, version, envelope) -> int:
        return self._write(
            """
            INSERT INTO investment_outbox (event_id, principal, version, envelope, published)
            VALUES (?, ?, ?, ?, 0)
            """,
            (event_id, principal, version, envelope),
        )

    def valuation(self, principal, request_id, ticket_digest) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM investment_valuations
            WHERE principal=? AND (request_id=? OR ticket_digest=?)
            ORDER BY request_id=? DESC
            LIMIT 1
            """,
            (principal, request_id, ticket_digest, request_id),
        )

    def save_valuation(
        self, *, principal, request_id, valuation_id, fact_version, ticket_digest, summary, created_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO investment_valuations (principal, request_id, valuation_id, fact_version,
            ticket_digest, summary, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (principal, request_id, valuation_id, fact_version, ticket_digest, summary, created_at),
        )

    def mandate_facts(self, principal, mandate_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT f.*
            FROM investment_run_facts f
            JOIN execution_jobs x USING(execution_id)
            WHERE f.principal=? AND x.mandate_id=?
            """,
            (principal, mandate_id),
        )

    def document(self, principal) -> Record | None:
        return self._one("SELECT document FROM investment_facts WHERE principal = ?", (principal,))

    def execution_facts(self, execution_id) -> Record | None:
        return self._one("SELECT * FROM investment_run_facts WHERE execution_id=?", (execution_id,))

    def current_version(self, principal) -> Record | None:
        return self._one("SELECT version FROM investment_facts WHERE principal=?", (principal,))
