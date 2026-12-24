"""产业链资料的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Industry(SQLiteQueries):
    def state(self, principal) -> Record | None:
        return self._one(
            "SELECT revision, document FROM industry_chain_state WHERE principal=?",
            (principal,),
        )

    def prepared(self, principal, session, request_key) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM industry_chain_previews
            WHERE principal=? AND session=? AND request_key=?
            """,
            (principal, session, request_key),
        )

    def create_preview(
        self, *, identifier, principal, session, request_key, fingerprint, action, payload, base_version,
        expires_at, status, result,
    ) -> int:
        return self._write(
            """
            INSERT INTO industry_chain_previews (id, principal, session, request_key, fingerprint, action,
            payload, base_version, expires_at, status, result)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, session, request_key, fingerprint, action, payload,
                base_version, expires_at, status, result,
            ),
        )

    def preview(self, identifier) -> Record | None:
        return self._one("SELECT * FROM industry_chain_previews WHERE id=?", (identifier,))

    def owned(self, preview_id, principal, session) -> Record | None:
        return self._one(
            "SELECT * FROM industry_chain_previews WHERE id=? AND principal=? AND session=?",
            (preview_id, principal, session),
        )

    def busy(self) -> Record | None:
        return self._one("SELECT 1 FROM industry_chain_previews WHERE status='running'")

    def start(self, identifier) -> int:
        return self._write("UPDATE industry_chain_previews SET status='running' WHERE id=?", (identifier,))

    def status(self, identifier) -> Record | None:
        return self._one("SELECT status FROM industry_chain_previews WHERE id=?", (identifier,))

    def save_state(self, principal, revision, document) -> int:
        return self._write(
            """
            INSERT INTO industry_chain_state (principal, revision, document)
            VALUES (?, ?, ?)
            ON CONFLICT(principal) DO UPDATE
            SET revision=excluded.revision, document=excluded.document
            """,
            (principal, revision, document),
        )

    def commit(self, result, identifier) -> int:
        return self._write(
            "UPDATE industry_chain_previews SET status='committed',result=? WHERE id=?",
            (result, identifier),
        )

    def fail(self, result, identifier) -> int:
        return self._write(
            """
            UPDATE industry_chain_previews
            SET status='failed', result=?
            WHERE id=? AND status='running'
            """,
            (result, identifier),
        )

    def running(self) -> list[Record]:
        return self._all("SELECT * FROM industry_chain_previews WHERE status='running'")

    def recover(self, status, result, identifier) -> int:
        return self._write(
            "UPDATE industry_chain_previews SET status=?,result=? WHERE id=?",
            (status, result, identifier),
        )
