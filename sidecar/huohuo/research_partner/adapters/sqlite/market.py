"""行情与来源版本的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Market(SQLiteQueries):
    def mark_index_time(self, updated_at, principal, scope_key, source) -> int:
        return self._write(
            "UPDATE source_heads SET updated_at=? WHERE principal=? AND scope_key=? AND source=?",
            (updated_at, principal, scope_key, source),
        )

    def index_head(self, principal, scope_key, source) -> Record | None:
        return self._one(
            """
            SELECT h.updated_at, json_extract(v.document, '$.values.items[0].price'), c.status
            FROM source_heads h JOIN source_versions v ON v.event_id=h.event_id
            LEFT JOIN source_checks c ON c.principal=h.principal AND c.scope_key=h.scope_key
            WHERE h.principal=? AND h.scope_key=? AND h.source=?
            """,
            (principal, scope_key, source),
        )

    def current_index_price(self, attempt_id, scope_key, source) -> Record | None:
        return self._one(
            """
            SELECT json_extract(v.document, '$.values.items[0].price') AS price, e.id AS execution_id
            FROM attempts a JOIN executions e ON e.id=a.execution_id
            LEFT JOIN execution_jobs j ON j.execution_id=e.id
            LEFT JOIN data_source_job_bindings b ON b.job_id=j.job_id AND b.principal=e.principal
            JOIN source_heads h ON h.principal=e.principal
            JOIN source_versions v ON v.event_id=h.event_id
            LEFT JOIN source_checks c ON c.principal=h.principal AND c.scope_key=h.scope_key
            WHERE a.id=? AND h.scope_key=COALESCE(b.scope_key,?)
              AND h.source=CASE WHEN b.scope_key IS NULL THEN ? ELSE 'market_quote' END
              AND (c.status IS NULL OR c.status IN ('ok', 'collecting'))
            """,
            (attempt_id, scope_key, source),
        )

    def event_document(self, principal, scope_key, event_id) -> Record | None:
        return self._one(
            """
            SELECT document
            FROM source_versions
            WHERE principal=? AND scope_key=? AND event_id=?
            """,
            (principal, scope_key, event_id),
        )

    def latest_publication(self, principal, scope_key) -> Record | None:
        return self._one(
            """
            SELECT s.document, s.event_id, s.version
            FROM source_heads h
            JOIN source_versions s ON h.event_id=s.event_id AND h.principal=s.principal AND
            h.scope_key=s.scope_key AND h.source=s.source
            WHERE h.principal=? AND h.scope_key=? AND h.source='announcements'
            """,
            (principal, scope_key),
        )

    def versions(self, principal, scope_key) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM source_versions
            WHERE principal=? AND scope_key=?
            ORDER BY observed_at DESC
            """,
            (principal, scope_key),
        )

    def bound_document(self, execution_id) -> Record | None:
        return self._one(
            """
            SELECT COALESCE(json_extract(j.checkpoint_json,'$.intraday_quote'),s.document)
            FROM execution_jobs x
            JOIN research_jobs j ON j.job_id=x.job_id
            JOIN source_versions s ON s.event_id=COALESCE(json_extract(j.checkpoint_json,'$.initial_quote_event'),
                j.trigger_event_id)
            WHERE x.execution_id=?
            """,
            (execution_id,),
        )

    def current_event(self, event_id) -> Record | None:
        return self._one(
            """
            SELECT h.event_id
            FROM source_versions v
            JOIN source_heads h ON h.principal=v.principal AND h.scope_key=v.scope_key AND h.source=v.source
            WHERE v.event_id=?
            """,
            (event_id,),
        )

    def head(self, principal, scope_key, source) -> Record | None:
        return self._one(
            """
            SELECT event_id, content_version
            FROM source_heads
            WHERE principal=? AND scope_key=? AND source=?
            """,
            (principal, scope_key, source),
        )

    def append_version(
        self, *, event_id, principal, subject, scope_key, source, version, document, observed_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO source_versions(event_id, principal, subject, scope_key, source, version, document,
            observed_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (event_id, principal, subject, scope_key, source, version, document, observed_at),
        )

    def replace_head(self, principal, scope_key, source, event_id, content_version, updated_at) -> int:
        return self._write(
            """
            INSERT INTO source_heads(principal, scope_key, source, event_id, content_version, updated_at)
            VALUES(?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, scope_key, source) DO UPDATE
            SET event_id=excluded.event_id, content_version=excluded.content_version,
            updated_at=excluded.updated_at
            """,
            (principal, scope_key, source, event_id, content_version, updated_at),
        )

    def events(self, principal, scope_key) -> Iterator[Record]:
        return self._rows(
            "SELECT event_id FROM source_heads WHERE principal=? AND scope_key=?",
            (principal, scope_key),
        )
