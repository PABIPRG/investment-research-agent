"""资料源连接的 SQLite 读写。"""
from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from threading import local

from ...repositories.records import Record
from .base import SQLiteQueries


class Sources(SQLiteQueries):
    def __init__(self, connect):
        super().__init__(connect)
        self._local = local()

    @contextmanager
    def _share_settings(self):
        """限于同一只读事务。只复用不可变的配置行，每次仍由领域层核对范围和权限。"""
        self._local.settings = {}
        try:
            yield
        finally:
            del self._local.settings

    def _setting(self, sql, params) -> Record | None:
        settings = getattr(self._local, "settings", None)
        if settings is None:
            return self._one(sql, params)
        key = (sql, params)
        if key not in settings:
            settings[key] = self._one(sql, params)
        return settings[key]

    def account(self, principal, connection_id) -> Record | None:
        return self._setting(
            "SELECT * FROM data_source_connections WHERE principal=? AND connection_id=?",
            (principal, connection_id),
        )

    def bump_revision(
        self, principal, connection_id, adapter_id, credential_revision, removed, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_connections(principal, connection_id, profile, adapter_id, revision,
            credential_revision, removed, updated_at)
            VALUES(?, ?,'personal', ?, 2, ?, ?, ?)
            ON CONFLICT(principal, connection_id) DO UPDATE
            SET revision=revision+1, credential_revision=credential_revision+excluded.credential_revision,
            removed=excluded.removed, updated_at=excluded.updated_at
            """,
            (principal, connection_id, adapter_id, credential_revision, removed, updated_at),
        )

    def clear_health(self, principal, provider_id) -> int:
        return self._write(
            "DELETE FROM data_source_health WHERE principal=? AND provider_id=?",
            (principal, provider_id),
        )

    def reset_scope(self, principal, connection_id) -> int:
        return self._write(
            """
            UPDATE data_source_connections
            SET scope_json='{}', scope_revision=scope_revision+1
            WHERE principal=? AND connection_id=?
            """,
            (principal, connection_id),
        )

    def preference(self, principal, provider_id) -> Record | None:
        return self._setting(
            """
            SELECT enabled, priority
            FROM data_source_providers
            WHERE principal=? AND provider_id=?
            """,
            (principal, provider_id),
        )

    def account_ids(self, principal, profile) -> Iterator[Record]:
        return self._rows(
            """
            SELECT connection_id
            FROM data_source_connections
            WHERE principal=? AND profile=? AND removed=0 AND adapter_id<>connection_id
            """,
            (principal, profile),
        )

    def upstream(self, principal, profile, upstream) -> Record | None:
        return self._setting(
            """
            SELECT enabled, revision
            FROM data_source_upstreams
            WHERE principal=? AND profile=? AND upstream=?
            """,
            (principal, profile, upstream),
        )

    def routes(self, principal, profile) -> Iterator[Record]:
        return self._rows(
            """
            SELECT market, capability, mode, connections_json, revision
            FROM data_source_routes
            WHERE principal=? AND profile=?
            ORDER BY market, capability
            """,
            (principal, profile),
        )

    def pending_review(self, principal, connection_id) -> Record | None:
        return self._one(
            "SELECT 1 FROM data_source_review WHERE principal=? AND connection_id=?",
            (principal, connection_id),
        )

    def verifications(self, principal, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT *
            FROM data_source_verifications
            WHERE principal=? AND connection_id=?
            ORDER BY checked_at DESC
            """,
            (principal, connection_id),
        )

    def attempts(self, principal, profile, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT a.execution_id, a.market, a.capability, a.upstream, a.status, a.reason, a.created_at,
            q.expected, q.accepted, q.rejected, q.reason AS quality_reason
            FROM data_source_attempts a
            LEFT JOIN data_source_attempt_quality q ON q.attempt_id=a.id
            WHERE a.principal=? AND a.profile=? AND a.connection_id=?
            ORDER BY a.id DESC
            LIMIT 12
            """,
            (principal, profile, connection_id),
        )

    def operation(self, principal, request_id) -> Record | None:
        return self._one(
            """
            SELECT payload_digest, receipt
            FROM data_source_operations
            WHERE principal=? AND request_id=?
            """,
            (principal, request_id),
        )

    def save_operation(self, principal, request_id, payload_digest, receipt, created_at) -> int:
        return self._write(
            """
            INSERT INTO data_source_operations (principal, request_id, payload_digest, receipt, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (principal, request_id, payload_digest, receipt, created_at),
        )

    def set_upstream(self, principal, profile, upstream, enabled, revision, updated_at) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO data_source_upstreams (principal, profile, upstream, enabled, revision,
            updated_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (principal, profile, upstream, enabled, revision, updated_at),
        )

    def shared_accounts(self, principal, adapter_id, connection_id) -> Iterator[Record]:
        return self._rows(
            """
            SELECT connection_id
            FROM data_source_connections
            WHERE principal=? AND adapter_id=? AND removed=0 AND connection_id<>?
            ORDER BY connection_id
            """,
            (principal, adapter_id, connection_id),
        )

    def set_route(
        self, *, principal, profile, market, capability, mode, connections_json, revision, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO data_source_routes (principal, profile, market, capability, mode,
            connections_json, revision, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (principal, profile, market, capability, mode, connections_json, revision, updated_at),
        )

    def create_account(self, principal, connection_id, profile, adapter_id, name, updated_at) -> int:
        return self._write(
            """
            INSERT INTO data_source_connections(principal, connection_id, profile, adapter_id, name,
            updated_at)
            VALUES(?, ?, ?, ?, ?, ?)
            """,
            (principal, connection_id, profile, adapter_id, name, updated_at),
        )

    def record_attempt(
        self, *, principal, profile, execution_id, connection_id, revision, market, capability, upstream,
        status, reason, created_at,
    ) -> int:
        return self._insert(
            """
            INSERT INTO data_source_attempts(principal, profile, execution_id, connection_id, revision, market,
            capability, upstream, status, reason, created_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                principal, profile, execution_id, connection_id, revision, market, capability,
                upstream, status, reason, created_at,
            ),
        )

    def record_quality(self, attempt_id, expected, accepted, rejected, reason) -> int:
        return self._write(
            """
            INSERT INTO data_source_attempt_quality (attempt_id, expected, accepted, rejected, reason)
            VALUES (?, ?, ?, ?, ?)
            """,
            (attempt_id, expected, accepted, rejected, reason),
        )

    def preferences(self, principal) -> list[Record]:
        return self._all("SELECT * FROM data_source_providers WHERE principal = ?", (principal,))

    def config(self, principal, provider_id) -> Record | None:
        return self._setting(
            """
            SELECT config, revision
            FROM data_source_configs
            WHERE principal = ? AND provider_id = ?
            """,
            (principal, provider_id),
        )

    def health(self, principal, provider_id) -> Record | None:
        return self._one(
            """
            SELECT status, consecutive_failures, circuit_open_until, last_error_code, last_error_message,
            last_checked_at
            FROM data_source_health
            WHERE principal = ? AND provider_id = ?
            """,
            (principal, provider_id),
        )

    def audit(self, principal, action, provider_id, revision, body, created_at) -> int:
        return self._write(
            """
            INSERT INTO data_source_audit(principal, action, provider_id, revision, body, created_at)
            VALUES(?, ?, ?, ?, ?, ?)
            """,
            (principal, action, provider_id, revision, body, created_at),
        )

    def confirm_review(self, principal, connection_id) -> int:
        return self._write(
            "DELETE FROM data_source_review WHERE principal=? AND connection_id=?",
            (principal, connection_id),
        )

    def save_preference(
        self, *, principal, provider_id, provider_kind, display_name, tier, enabled, priority, endpoint_url,
        custom_spec_json, status, revision, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_providers(principal, provider_id, provider_kind, display_name, tier,
            enabled, priority, endpoint_url, custom_spec_json, status, revision, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, provider_id) DO UPDATE
            SET enabled=excluded.enabled, priority=excluded.priority, revision=excluded.revision,
            updated_at=excluded.updated_at
            """,
            (
                principal, provider_id, provider_kind, display_name, tier, enabled, priority,
                endpoint_url, custom_spec_json, status, revision, updated_at,
            ),
        )

    def save_config(self, principal, provider_id, config, revision, updated_at) -> int:
        return self._write(
            """
            INSERT INTO data_source_configs(principal, provider_id, config, revision, updated_at)
            VALUES(?, ?, ?, ?, ?)
            ON CONFLICT(principal, provider_id) DO UPDATE
            SET config=excluded.config, revision=excluded.revision, updated_at=excluded.updated_at
            """,
            (principal, provider_id, config, revision, updated_at),
        )

    def reset_health(self, principal, provider_id) -> int:
        return self._write(
            """
            INSERT INTO data_source_health(principal, provider_id, status, consecutive_failures,
            circuit_open_until, last_error_code, last_error_message)
            VALUES(?, ?, 'unknown', 0, 0.0, NULL, NULL)
            ON CONFLICT(principal, provider_id) DO UPDATE
            SET status='unknown', consecutive_failures=0, circuit_open_until=0.0, last_error_code=NULL,
            last_error_message=NULL
            """,
            (principal, provider_id),
        )

    def disable_provider(self, revision, updated_at, principal, provider_id) -> int:
        return self._write(
            """
            UPDATE data_source_providers
            SET enabled=0, revision=?, updated_at=?
            WHERE principal=? AND provider_id=?
            """,
            (revision, updated_at, principal, provider_id),
        )

    def record_health(
        self, *, principal, provider_id, status, consecutive_failures, circuit_open_until, last_error_code,
        last_error_message, last_checked_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_health(principal, provider_id, status, consecutive_failures,
            circuit_open_until, last_error_code, last_error_message, last_checked_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(principal, provider_id) DO UPDATE
            SET status=excluded.status, consecutive_failures=excluded.consecutive_failures,
            circuit_open_until=excluded.circuit_open_until, last_error_code=excluded.last_error_code,
            last_error_message=excluded.last_error_message, last_checked_at=excluded.last_checked_at
            """,
            (
                principal, provider_id, status, consecutive_failures, circuit_open_until,
                last_error_code, last_error_message, last_checked_at,
            ),
        )

    def register(
        self, *, principal, provider_id, provider_kind, display_name, tier, enabled, priority, endpoint_url,
        custom_spec_json, status, revision, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO data_source_providers(principal, provider_id, provider_kind, display_name, tier,
            enabled, priority, endpoint_url, custom_spec_json, status, revision, updated_at)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                principal, provider_id, provider_kind, display_name, tier, enabled, priority,
                endpoint_url, custom_spec_json, status, revision, updated_at,
            ),
        )

    def reset_definition(self, principal, provider_id) -> int:
        return self._write(
            """
            UPDATE data_source_providers
            SET status='definition', enabled=0, revision=revision+1
            WHERE principal=? AND provider_id=?
            """,
            (principal, provider_id),
        )

    def delete_provider(self, principal, provider_id) -> int:
        return self._write(
            "DELETE FROM data_source_providers WHERE principal=? AND provider_id=?",
            (principal, provider_id),
        )

    def save_verification(
        self, *, principal, connection_id, market, capability, upstream, revision, upstream_revision, status,
        details, checked_at,
    ) -> int:
        return self._write(
            """
            INSERT OR REPLACE INTO data_source_verifications (principal, connection_id, market, capability,
            upstream, revision, upstream_revision, status, details, checked_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                principal, connection_id, market, capability, upstream, revision,
                upstream_revision, status, details, checked_at,
            ),
        )

    def replace_receipt(self, receipt, principal, request_id) -> int:
        return self._write(
            "UPDATE data_source_operations SET receipt=? WHERE principal=? AND request_id=?",
            (receipt, principal, request_id),
        )

    def remove_credentials(self, principal: str, provider_id: str) -> int:
        removed = self._write(
            "DELETE FROM data_source_configs WHERE principal=? AND provider_id=?", (principal, provider_id),
        )
        return removed + self.clear_health(principal, provider_id)

    def remove_account(self, principal: str, provider_id: str) -> int:
        removed = self.delete_provider(principal, provider_id)
        return removed + self.remove_credentials(principal, provider_id)

    def update_account(
        self, principal: str, connection_id: str, updated_at: str, name: str | None, scope: str | None,
    ) -> int:
        return self._write(
            """UPDATE data_source_connections SET updated_at=?, name=COALESCE(?, name),
               scope_json=COALESCE(?, scope_json), scope_revision=scope_revision + (? IS NOT NULL)
               WHERE principal=? AND connection_id=?""",
            (updated_at, name, scope, scope, principal, connection_id),
        )
