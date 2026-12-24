"""策略建议的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Suggestions(SQLiteQueries):
    def add(
        self, *, identifier, principal, source_kind, source_id, fingerprint, document, status, created_at,
        strategy_id,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO strategy_suggestions (id, principal, source_kind, source_id, fingerprint,
            document, status, created_at, strategy_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, source_kind, source_id, fingerprint, document, status,
                created_at, strategy_id,
            ),
        )

    def pending(self, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT id, source_kind, source_id, document, status, created_at, strategy_id
            FROM strategy_suggestions
            WHERE principal=?
            ORDER BY created_at DESC, id
            LIMIT 50
            """,
            (principal,),
        )

    def owned(self, suggestion_id, principal) -> Record | None:
        return self._one(
            "SELECT * FROM strategy_suggestions WHERE id=? AND principal=?",
            (suggestion_id, principal),
        )

    def accept(self, strategy_id, identifier) -> int:
        return self._write(
            "UPDATE strategy_suggestions SET status='accepted',strategy_id=? WHERE id=?",
            (strategy_id, identifier),
        )
