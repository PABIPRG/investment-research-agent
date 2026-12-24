"""个人偏好的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Personalization(SQLiteQueries):
    def document(self, principal) -> Record | None:
        return self._one("SELECT document FROM personalization_state WHERE principal = ?", (principal,))

    def state(self, principal) -> Record | None:
        return self._one(
            "SELECT version,document FROM personalization_state WHERE principal=?",
            (principal,),
        )

    def save(self, principal, version, document) -> int:
        return self._write(
            """
            INSERT INTO personalization_state (principal, version, document)
            VALUES (?, ?, ?)
            ON CONFLICT(principal) DO UPDATE
            SET version=excluded.version, document=excluded.document
            """,
            (principal, version, document),
        )

    def audit(self, principal, version, action, detail, recorded_at) -> int:
        return self._write(
            """
            INSERT INTO personalization_audit (principal, version, action, detail, recorded_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, version, action, detail, recorded_at),
        )

    def add_preview(self, identifier, principal, version, context_version, payload) -> int:
        return self._write(
            """
            INSERT INTO personalization_previews (id, principal, version, context_version, payload)
            VALUES (?, ?, ?, ?, ?)
            """,
            (identifier, principal, version, context_version, payload),
        )

    def preview(self, principal, identifier) -> Record | None:
        return self._one(
            "SELECT * FROM personalization_previews WHERE principal=? AND id=?",
            (principal, identifier),
        )

    def receipt(self, principal, request_key) -> Record | None:
        return self._one(
            "SELECT * FROM personalization_receipts WHERE principal=? AND request_key=?",
            (principal, request_key),
        )

    def save_receipt(self, principal, request_key, fingerprint, result) -> int:
        return self._write(
            """
            INSERT INTO personalization_receipts (principal, request_key, fingerprint, result)
            VALUES (?, ?, ?, ?)
            """,
            (principal, request_key, fingerprint, result),
        )

    def clear_audit(self, principal) -> int:
        return self._write(
            """
            DELETE
            FROM personalization_audit
            WHERE principal=? AND action IN ('reading','feedback','retention')
            """,
            (principal,),
        )

    def clear_previews(self, principal, identifier) -> int:
        return self._write(
            "DELETE FROM personalization_previews WHERE principal=? AND id!=?",
            (principal, identifier),
        )

    def clear_receipts(self, principal) -> int:
        return self._write("DELETE FROM personalization_receipts WHERE principal=?", (principal,))
