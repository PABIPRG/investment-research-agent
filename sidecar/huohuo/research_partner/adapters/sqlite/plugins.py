"""策略包的 SQLite 读写。"""
from __future__ import annotations

from ...repositories.records import Record
from .base import SQLiteQueries


class Plugins(SQLiteQueries):
    def audit(self, principal, action, package_id, version, body, created_at) -> int:
        return self._write(
            """
            INSERT INTO strategy_plugin_audit(principal, action, package_id, version, body, created_at)
            VALUES(?, ?, ?, ?, ?, ?)
            """,
            (principal, action, package_id, version, body, created_at),
        )

    def identity(self, principal, package_id, version) -> Record | None:
        return self._one(
            """
            SELECT status, checksum_sha256
            FROM strategy_plugins
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (principal, package_id, version),
        )

    def status(self, principal, package_id, version) -> Record | None:
        return self._one(
            """
            SELECT status
            FROM strategy_plugins
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (principal, package_id, version),
        )

    def reinstall(
        self, *, trust_level, checksum_sha256, signature, manifest_json, installed_at, installed_by_principal,
        updated_at, principal, package_id, version,
    ) -> int:
        return self._write(
            """
            UPDATE strategy_plugins
            SET status = 'installed', trust_level = ?, checksum_sha256 = ?, signature = ?, manifest_json = ?,
            installed_at = ?, installed_by_principal = ?, updated_at = ?, revision = revision + 1
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (
                trust_level, checksum_sha256, signature, manifest_json, installed_at,
                installed_by_principal, updated_at, principal, package_id, version,
            ),
        )

    def install(
        self, *, principal, package_id, version, tier, trust_level, checksum_sha256, signature, manifest_json,
        installed_at, installed_by_principal, updated_at,
    ) -> int:
        return self._write(
            """
            INSERT INTO strategy_plugins(principal, package_id, version, tier, trust_level, checksum_sha256,
            signature, manifest_json, status, installed_at, installed_by_principal, updated_at, revision)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'installed', ?, ?, ?, 1)
            """,
            (
                principal, package_id, version, tier, trust_level, checksum_sha256, signature,
                manifest_json, installed_at, installed_by_principal, updated_at,
            ),
        )

    def find(self, principal, package_id, version) -> Record | None:
        return self._one(
            """
            SELECT *
            FROM strategy_plugins
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (principal, package_id, version),
        )

    def set_status(self, status, updated_at, principal, package_id, version) -> int:
        return self._write(
            """
            UPDATE strategy_plugins
            SET status = ?, updated_at = ?, revision = revision + 1
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (status, updated_at, principal, package_id, version),
        )

    def uninstall(self, updated_at, principal, package_id, version) -> int:
        return self._write(
            """
            UPDATE strategy_plugins
            SET status = 'uninstalled', updated_at = ?, revision = revision + 1
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (updated_at, principal, package_id, version),
        )

    def manifest(self, principal, package_id, version) -> Record | None:
        return self._one(
            """
            SELECT manifest_json
            FROM strategy_plugins
            WHERE principal = ? AND package_id = ? AND version = ?
            """,
            (principal, package_id, version),
        )

    def packages(self, principal: str, include_uninstalled: bool) -> list[Record]:
        sql = "SELECT * FROM strategy_plugins WHERE principal=?"
        if not include_uninstalled:
            sql += " AND status!='uninstalled'"
        return self._all(sql + " ORDER BY package_id, version", (principal,))

    def versions(
        self, principal: str, package_id: str, version: str | None, include_uninstalled: bool,
    ) -> list[Record]:
        sql = "SELECT * FROM strategy_plugins WHERE principal=? AND package_id=?"
        params = [principal, package_id]
        if not include_uninstalled:
            sql += " AND status!='uninstalled'"
        if version is not None:
            sql += " AND version=?"
            params.append(version)
        return self._all(sql + " ORDER BY version", params)
