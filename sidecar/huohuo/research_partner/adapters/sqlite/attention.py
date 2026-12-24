"""待处理事项的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Attention(SQLiteQueries):
    def for_source(self, principal, source_key) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM notification_attention
            WHERE principal=? AND source_key=?
            ORDER BY created_at DESC, rowid DESC
            LIMIT 1
            """,
            (principal, source_key),
        )

    def refresh(
        self, *, title, body, execution_id, source_token, source_checked_at, updated_at, identifier,
    ) -> int:
        return self._write(
            """
            UPDATE notification_attention
            SET title=?, body=?, execution_id=?, source_token=?, source_checked_at=?, updated_at=?
            WHERE id=?
            """,
            (title, body, execution_id, source_token, source_checked_at, updated_at, identifier),
        )

    def active_mandates(self) -> list[Record]:
        return self._all(
            """
            SELECT m.*, COALESCE(g.generation, 0) AS generation
            FROM mandates m
            LEFT JOIN mandate_generation g USING(mandate_id)
            """,
        )

    def latest_execution(self, mandate_id, revision, generation) -> Record | None:
        return self._one(
            """
            SELECT e.*
            FROM executions e
            JOIN execution_jobs x ON x.execution_id=e.id
            WHERE x.mandate_id=? AND x.revision=? AND x.generation=?
            ORDER BY e.created_at DESC, e.rowid DESC
            LIMIT 1
            """,
            (mandate_id, revision, generation),
        )

    def unresolved_mandates(self) -> list[Record]:
        return self._all(
            """
            SELECT id
            FROM notification_attention
            WHERE source_kind='mandate' AND status='pending'
            """,
        )

    def resolve(self, updated_at, identifier) -> int:
        return self._write(
            "UPDATE notification_attention SET status='resolved',updated_at=? WHERE id=?",
            (updated_at, identifier),
        )

    def unresolved_sessions(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM notification_attention
            WHERE principal=? AND source_kind='session' AND status='pending'
            """,
            (principal,),
        )

    def pending(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM notification_attention
            WHERE principal=? AND status='pending'
            ORDER BY created_at, id
            """,
            (principal,),
        )

    def deliveries(self, attention_id, principal) -> Iterator[Record]:
        return self._rows(
            """
            SELECT channel, status, detail, updated_at
            FROM notification_queue
            WHERE attention_id=? AND principal=?
            ORDER BY updated_at DESC
            """,
            (attention_id, principal),
        )

    def response(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM notification_response_commands WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def owned(self, identifier, principal) -> Record | None:
        return self._one(
            "SELECT * FROM notification_attention WHERE id=? AND principal=?",
            (identifier, principal),
        )

    def respond(self, seen_at, snooze_until, status, updated_at, identifier) -> int:
        return self._write(
            """
            UPDATE notification_attention
            SET seen_at=?, snooze_until=?, status=?, updated_at=?
            WHERE id=?
            """,
            (seen_at, snooze_until, status, updated_at, identifier),
        )

    def find(self, identifier) -> Record | None:
        return self._one("SELECT * FROM notification_attention WHERE id=?", (identifier,))

    def save_response(self, principal, request_key, fingerprint, receipt) -> int:
        return self._write(
            """
            INSERT INTO notification_response_commands (principal, request_key, fingerprint, receipt)
            VALUES (?, ?, ?, ?)
            """,
            (principal, request_key, fingerprint, receipt),
        )

    def due(self) -> list[Record]:
        return self._all("SELECT * FROM notification_attention WHERE status='pending'")

    def wake(self, identifier) -> int:
        return self._write(
            "UPDATE notification_attention SET snooze_until=NULL,round=round+1 WHERE id=?",
            (identifier,),
        )

    def create(
        self, *, id: str, principal: str, source_key: str, source_token: str, source_kind: str,
        kind: str, title: str, body: str, status: str, source_checked_at: float, created_at: float,
        updated_at: float, mandate_id: str | None = None, revision: int | None = None,
        generation: int | None = None, execution_id: str | None = None, session_id: str | None = None,
        interaction_id: str | None = None,
    ) -> int:
        return self._write(
            """INSERT INTO notification_attention(
                id, principal, source_key, source_token, source_kind, kind, title, body, status,
                source_checked_at, created_at, updated_at, mandate_id, revision, generation,
                execution_id, session_id, interaction_id)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (id, principal, source_key, source_token, source_kind, kind, title, body, status,
             source_checked_at, created_at, updated_at, mandate_id, revision, generation,
             execution_id, session_id, interaction_id),
        )
