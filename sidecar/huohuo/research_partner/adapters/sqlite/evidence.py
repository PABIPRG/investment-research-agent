"""依据与采用回执的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator

from ...repositories.records import Record
from .base import SQLiteQueries


class Evidence(SQLiteQueries):
    def comparison_sources(self, principal, object_id) -> list[Record]:
        return self._all(
            """
            SELECT reference_json
            FROM data_source_uses
            WHERE principal=? AND kind='comparison' AND object_id=?
            """,
            (principal, object_id),
        )

    def save_manifest(
        self, *, principal, kind, object_id, session, version, member_count, membership_digest,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_use_sets (principal, kind, object_id, session, version, member_count,
            membership_digest)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (principal, kind, object_id, session, version, member_count, membership_digest),
        )

    def previous_uses(self) -> Iterator[Record]:
        return self._rows("SELECT * FROM data_source_uses ORDER BY principal,kind,object_id")

    def manifest(self, principal, kind, object_id) -> Record | None:
        return self._one(
            "SELECT * FROM data_source_use_sets WHERE principal=? AND kind=? AND object_id=?",
            (principal, kind, object_id),
        )

    def members(self, principal, kind, object_id) -> list[Record]:
        return self._all(
            "SELECT * FROM data_source_uses WHERE principal=? AND kind=? AND object_id=?",
            (principal, kind, object_id),
        )

    def save_uses(self, rows) -> int:
        return self._many(
            """
            INSERT INTO data_source_uses (principal, session, kind, object_id, role, connection_id, proof,
            reference_json, fields_json, formula, result_digest, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            rows,
        )

    def session_objects(self, principal, session, kind) -> Iterator[Record]:
        return self._rows(
            """
            SELECT object_id
            FROM data_source_use_sets
            WHERE principal=? AND session=? AND kind=?
            UNION SELECT object_id
            FROM data_source_uses
            WHERE principal=? AND session=? AND kind=?
            ORDER BY object_id
            """,
            (principal, session, kind, principal, session, kind),
        )

    def adopt(self, principal, proof, execution_id, created_at) -> int:
        return self._write(
            """
            INSERT OR IGNORE INTO data_source_adoptions (principal, proof, execution_id, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (principal, proof, execution_id, created_at),
        )

    def adopted(self, principal, proof, execution_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM data_source_adoptions
            WHERE principal=? AND proof=? AND execution_id=?
            """,
            (principal, proof, execution_id),
        )

    def uses_by_connection(self, principal, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT kind, object_id, fields_json, role, formula, reference_json, created_at, session, proof
            FROM data_source_uses
            WHERE principal=? AND connection_id=?
            """,
            (principal, connection_id),
        )

    def incomplete_sets(self, principal) -> Record | None:
        # A deleted last use no longer identifies its connection. Do not claim
        # a complete negative answer for any connection of this principal.
        return self._one(
            """
            SELECT 1 FROM data_source_use_sets s WHERE s.principal=?
            AND s.member_count != (SELECT count(*) FROM data_source_uses u
                WHERE u.principal=s.principal AND u.kind=s.kind AND u.object_id=s.object_id)
            LIMIT 1
            """,
            (principal,),
        )

    def deliveries(self, principal) -> Iterator[Record]:
        return self._rows(
            """SELECT artifact_id, manifest_digest, created_at FROM data_source_deliveries
               WHERE principal=? ORDER BY created_at DESC, artifact_id""",
            (principal,),
        )

    def publish(self, principal, artifact_id, manifest_digest, created_at) -> int:
        return self._write(
            """
            INSERT INTO data_source_deliveries (principal, artifact_id, manifest_digest, created_at)
            VALUES (?, ?, ?, ?)
            """,
            (principal, artifact_id, manifest_digest, created_at),
        )

    def delivery(self, principal, artifact_id) -> Record | None:
        return self._one(
            """
            SELECT manifest_digest
            FROM data_source_deliveries
            WHERE principal=? AND artifact_id=?
            """,
            (principal, artifact_id),
        )

    def origins(self, principal, result_digest, proof) -> Iterator[Record]:
        return self._rows(
            """
            SELECT DISTINCT kind, object_id, session
            FROM data_source_uses
            WHERE principal=? AND kind IN ('execution','attempt') AND result_digest=? AND proof=?
            """,
            (principal, result_digest, proof),
        )

    def first_seen(self, principal, connection_id, version_key) -> Record | None:
        return self._one(
            """
            SELECT first_observed_at
            FROM data_source_first_seen
            WHERE principal=? AND connection_id=? AND version_key=?
            """,
            (principal, connection_id, version_key),
        )

    def observe(self, rows) -> int:
        return self._many(
            """
            INSERT OR IGNORE INTO data_source_first_seen (principal, connection_id, version_key,
            first_observed_at)
            VALUES (?, ?, ?, ?)
            """,
            rows,
        )

    def attempt_manifest(self, principal, object_id) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM data_source_use_sets
            WHERE principal=? AND kind='attempt' AND object_id=?
            """,
            (principal, object_id),
        )

    def tool_has_uses(self, principal, object_id, session) -> Record | None:
        return self._one(
            """
            SELECT 1
            FROM data_source_uses
            WHERE principal=? AND kind='tool' AND object_id=? AND session=?
            """,
            (principal, object_id, session),
        )

    def count_by_connection(self, principal, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT kind, count(DISTINCT object_id) AS total
            FROM data_source_uses
            WHERE principal=? AND connection_id=?
            GROUP BY kind
            ORDER BY kind
            """,
            (principal, connection_id),
        )

    def used_upstreams(self, principal, mandate_id, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT DISTINCT json_extract(u.reference_json,'$.upstream')
            FROM data_source_uses u
            JOIN t_trade_watch w ON u.principal=w.principal AND u.object_id=w.source_decision_id
            WHERE u.kind='decision' AND u.principal=? AND w.mandate_id=? AND u.connection_id=? AND w.status IN
            ('armed','triggered')
            """,
            (principal, mandate_id, connection_id),
        )
