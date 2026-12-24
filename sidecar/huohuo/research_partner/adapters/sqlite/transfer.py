"""旧资料导入与档案的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Transfer(SQLiteQueries):
    def strategy_archives(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT id, source_id, document, imported_at
            FROM legacy_transfer_archives
            WHERE principal=? AND category='strategies' AND (source_id LIKE 'shadow_equity:%' OR source_id LIKE
            'evolution_previews:%')
            ORDER BY imported_at, id
            """,
            (principal,),
        )

    def mandate_versions(self, principal_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT mandate_id, current_revision, status, updated_at
            FROM mandates
            WHERE principal_id=?
            ORDER BY mandate_id
            """,
            (principal_id,),
        )

    def previous_upload(self, principal, session, request_key) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM legacy_transfer_uploads
            WHERE principal=? AND session=? AND request_key=?
            """,
            (principal, session, request_key),
        )

    def upload_count(self, principal) -> Record | None:
        return self._one("SELECT count(*) FROM legacy_transfer_uploads WHERE principal=?", (principal,))

    def create_upload(
        self, *, identifier, principal, session, request_key, fingerprint, filename, payload, summary,
        created_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO legacy_transfer_uploads (id, principal, session, request_key, fingerprint, filename,
            payload, summary, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, session, request_key, fingerprint, filename, payload,
                summary, created_at,
            ),
        )

    def upload(self, identifier) -> Record | None:
        return self._one("SELECT * FROM legacy_transfer_uploads WHERE id=?", (identifier,))

    def uploads(self, principal) -> list[Record]:
        return self._all(
            """
            SELECT *
            FROM legacy_transfer_uploads
            WHERE principal=?
            ORDER BY created_at DESC, id
            """,
            (principal,),
        )

    def prepared(self, principal, session, request_key) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM legacy_transfer_previews
            WHERE principal=? AND session=? AND request_key=?
            """,
            (principal, session, request_key),
        )

    def owned_upload(self, upload_id, principal) -> Record | None:
        return self._one(
            "SELECT * FROM legacy_transfer_uploads WHERE id=? AND principal=?",
            (upload_id, principal),
        )

    def create_preview(
        self, *, identifier, principal, session, request_key, fingerprint, upload_id, payload, base_version,
        expires_at, status, receipt,
    ) -> int:
        return self._write(
            """
            INSERT INTO legacy_transfer_previews (id, principal, session, request_key, fingerprint, upload_id,
            payload, base_version, expires_at, status, receipt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                identifier, principal, session, request_key, fingerprint, upload_id, payload,
                base_version, expires_at, status, receipt,
            ),
        )

    def preview(self, identifier) -> Record | None:
        return self._one("SELECT * FROM legacy_transfer_previews WHERE id=?", (identifier,))

    def owned_preview(self, identifier, principal, session) -> Record | None:
        return self._one(
            "SELECT * FROM legacy_transfer_previews WHERE id=? AND principal=? AND session=?",
            (identifier, principal, session),
        )

    def audit(self, identifier, principal, package_digest, selections, receipt, imported_at) -> int:
        return self._write(
            """
            INSERT INTO legacy_transfer_audit (id, principal, package_digest, selections, receipt, imported_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (identifier, principal, package_digest, selections, receipt, imported_at),
        )

    def commit(self, receipt, identifier) -> int:
        return self._write(
            "UPDATE legacy_transfer_previews SET status='committed',receipt=? WHERE id=?",
            (receipt, identifier),
        )

    def cancel(self, identifier) -> int:
        return self._write(
            "UPDATE legacy_transfer_previews SET status='cancelled' WHERE id=?",
            (identifier,),
        )

    def upload_id(self, upload_id, principal, session) -> Record | None:
        return self._one(
            "SELECT id FROM legacy_transfer_uploads WHERE id=? AND principal=? AND session=?",
            (upload_id, principal, session),
        )

    def cancel_upload(self, upload_id) -> int:
        return self._write(
            """
            UPDATE legacy_transfer_previews
            SET status='cancelled'
            WHERE upload_id=? AND status='pending'
            """,
            (upload_id,),
        )

    def delete_upload(self, upload_id) -> int:
        return self._write("DELETE FROM legacy_transfer_uploads WHERE id=?", (upload_id,))

    def archive(self, archive_id, principal) -> Record | None:
        return self._one(
            "SELECT * FROM legacy_transfer_archives WHERE id=? AND principal=?",
            (archive_id, principal),
        )

    def add_archive(
        self, *, identifier, principal, batch_id, category, source_id, title, document, source, imported_at,
    ) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO legacy_transfer_archives (id, principal, batch_id, category, source_id,
            title, document, source, imported_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (identifier, principal, batch_id, category, source_id, title, document, source, imported_at),
        )

    def archives(
        self, principal: str, category: str | None, offset: int, limit: int,
    ) -> tuple[list[Record], int]:
        where = "principal=?"
        args = [principal]
        if category is not None:
            where += " AND category=?"
            args.append(category)
        rows = self._all(
            f"""SELECT id, category, title, source_id, imported_at FROM legacy_transfer_archives
                WHERE {where} ORDER BY imported_at DESC, id LIMIT ? OFFSET ?""",
            (*args, limit, offset),
        )
        total = self._one(f"SELECT count(*) FROM legacy_transfer_archives WHERE {where}", args)
        return rows, total[0]
