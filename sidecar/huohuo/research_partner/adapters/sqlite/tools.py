"""研究工具的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Tools(SQLiteQueries):
    def result(self, principal, session, identifier) -> Record | None:
        return self._one(
            "SELECT result FROM research_tool_calls WHERE principal=? AND session=? AND id=?",
            (principal, session, identifier),
        )

    def result_for_tool(self, principal, session, identifier, tool_id) -> Record | None:
        return self._one(
            """
            SELECT result
            FROM research_tool_calls
            WHERE principal=? AND session=? AND id=? AND tool_id=?
            """,
            (principal, session, identifier, tool_id),
        )

    def request(self, identifier) -> Record | None:
        return self._one("SELECT request FROM research_tool_calls WHERE id=?", (identifier,))

    def replace_result(self, result, identifier) -> int:
        return self._write("UPDATE research_tool_calls SET result=? WHERE id=?", (result, identifier))

    def finish(self, result, identifier) -> int:
        return self._write(
            "UPDATE research_tool_calls SET result=? WHERE id=? AND result IS NULL",
            (result, identifier),
        )

    def source(self, identifier, principal, session) -> Record | None:
        return self._one(
            """
            SELECT tool_id, result
            FROM research_tool_calls
            WHERE id=? AND principal=? AND session=?
            """,
            (identifier, principal, session),
        )

    def discoveries(self, principal, session, first_tool, second_tool, since) -> list[Record]:
        return self._all(
            """
            SELECT id, tool_id, result, request, created_at
            FROM research_tool_calls
            WHERE principal=? AND session=? AND tool_id IN (?, ?) AND result IS NOT NULL AND created_at>?
            ORDER BY created_at DESC, id DESC
            LIMIT 40
            """,
            (principal, session, first_tool, second_tool, since),
        )

    def call(self, identifier) -> Record | None:
        return self._one("SELECT fingerprint,result FROM research_tool_calls WHERE id=?", (identifier,))

    def count_session(self, principal, session, created_at) -> Record | None:
        return self._one(
            """
            SELECT COUNT(*)
            FROM research_tool_calls
            WHERE principal=? AND session=? AND created_at>?
            """,
            (principal, session, created_at),
        )

    def create(
        self, *, identifier, principal, session, call_id, tool_id, fingerprint, request, result, created_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO research_tool_calls (id, principal, session, call_id, tool_id, fingerprint, request,
            result, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (identifier, principal, session, call_id, tool_id, fingerprint, request, result, created_at),
        )

    def evidence(self, evidence_id, principal, session) -> Record | None:
        return self._one(
            """
            SELECT tool_id, request, result
            FROM research_tool_calls
            WHERE id=? AND principal=? AND session=?
            """,
            (evidence_id, principal, session),
        )

    def review_history(self, principal, tool_id, limit) -> list[Record]:
        return self._all(
            """
            SELECT id, session, result
            FROM research_tool_calls
            WHERE principal=? AND tool_id=? AND result IS NOT NULL
            ORDER BY created_at DESC, id DESC
            LIMIT ?
            """,
            (principal, tool_id, limit),
        )
