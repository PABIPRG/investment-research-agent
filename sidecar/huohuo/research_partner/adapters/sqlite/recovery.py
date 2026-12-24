"""恢复核对的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Recovery(SQLiteQueries):
    def stamp(self, stamp) -> int:
        return self._write("UPDATE data_source_checkpoint SET stamp=? WHERE id=1", (stamp,))

    def checkpoint(self) -> Record | None:
        return self._one("SELECT stamp,epoch FROM data_source_checkpoint WHERE id=1")

    def disable_providers(self) -> int:
        return self._write("UPDATE data_source_providers SET enabled=0,revision=revision+1")

    def invalidate_scope(self) -> int:
        return self._write(
            """
            UPDATE data_source_connections
            SET revision=revision+1, scope_json='{}', scope_revision=scope_revision+1
            """,
        )

    def flag_review(self) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO data_source_review SELECT principal, connection_id
            FROM data_source_connections
            WHERE removed=0
            """,
        )

    def clear_health(self) -> int:
        return self._write("DELETE FROM data_source_health")

    def clear_verifications(self) -> int:
        return self._write("DELETE FROM data_source_verifications")

    def reset(self, epoch) -> int:
        return self._write(
            "INSERT OR REPLACE INTO data_source_checkpoint (id, stamp, epoch) VALUES (1,'',?)",
            (epoch,),
        )
