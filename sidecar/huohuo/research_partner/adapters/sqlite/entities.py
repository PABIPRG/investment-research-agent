"""证券确认的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Entities(SQLiteQueries):
    def current(self, principal, session, expires_at) -> Iterator[Record]:
        return self._rows(
            """
            SELECT payload
            FROM entity_confirmations
            WHERE principal=? AND session=? AND active=1 AND expires_at>?
            """,
            (principal, session, expires_at),
        )

    def save_snapshot(self, identifier, principal, session, version, payload, expires_at) -> int:
        return self._write(
            """
            INSERT INTO entity_snapshots (id, principal, session, version, payload, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (identifier, principal, session, version, payload, expires_at),
        )

    def snapshot(self, identifier, principal, session) -> Record | None:
        return self._one(
            "SELECT * FROM entity_snapshots WHERE id=? AND principal=? AND session=?",
            (identifier, principal, session),
        )

    def answer(self, snapshot_id, source_call) -> Record | None:
        return self._one(
            """
            SELECT fingerprint
            FROM entity_answer_requests
            WHERE snapshot_id=? AND source_call=?
            """,
            (snapshot_id, source_call),
        )

    def candidates(self, principal, session) -> list[Record]:
        return self._all(
            """
            SELECT id, payload
            FROM entity_confirmations
            WHERE principal=? AND session=? AND active=1
            """,
            (principal, session),
        )

    def revoke(self, identifier) -> int:
        return self._write("UPDATE entity_confirmations SET active=0 WHERE id=?", (identifier,))

    def confirm(
        self, *, identifier, principal, session, snapshot_id, mention_id, entity_id, payload, source_call,
        expires_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO entity_confirmations (id, principal, session, snapshot_id, mention_id, entity_id,
            payload, source_call, expires_at, active)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
            """,
            (
                identifier, principal, session, snapshot_id, mention_id, entity_id, payload,
                source_call, expires_at,
            ),
        )

    def record_answer(self, snapshot_id, source_call, fingerprint) -> int:
        return self._write(
            """
            INSERT INTO entity_answer_requests (snapshot_id, source_call, fingerprint)
            VALUES (?, ?, ?)
            """,
            (snapshot_id, source_call, fingerprint),
        )

    def owned(self, identifier, principal, session, expires_at) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM entity_confirmations
            WHERE id=? AND principal=? AND session=? AND active=1 AND expires_at>?
            """,
            (identifier, principal, session, expires_at),
        )

    def session_state(self, principal, session, snapshot_id, expires_at) -> Iterator[Record]:
        return self._rows(
            """
            SELECT payload, mention_id, snapshot_id, active, expires_at
            FROM entity_confirmations
            WHERE principal=? AND session=? AND (snapshot_id=? OR (active=1 AND expires_at>?))
            """,
            (principal, session, snapshot_id, expires_at),
        )

    def confirmed_payload(self, identifier, principal, session) -> Record | None:
        return self._one(
            "SELECT payload FROM entity_confirmations WHERE id=? AND principal=? AND session=?",
            (identifier, principal, session),
        )
