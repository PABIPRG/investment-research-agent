# -*- coding: utf-8 -*-
"""策略插件注册表：按 principal 隔离的内置 + 已安装插件清单、安装/启停/卸载/导出。

- 内置 6+1 包对所有 principal 可见（trust_level='builtin'），不可改状态、不可卸载。
- 已安装插件只存 manifest 与元数据；对外视图绝不返回磁盘路径。
- 卸载受只读引用保护：被策略（strategy_documents.collection='strategies' 的
  plugin_ref）引用时仅标记 uninstalled 并保留磁盘文件。
"""

from __future__ import annotations

import io
import json
import os
import shutil
import tempfile
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from ...contracts import canonical
from .builtins import BUILTIN_MANIFESTS, get_builtin_manifest
from .contracts import (
    ParamsInvalidError,
    PluginConflictError,
    StrategyPluginError,
    VALID_TRUST_LEVELS,
)
from .installer import (
    TierAuditPipeline,
    build_install_preview,
    parse_hhstrat_zip,
)
from .manifest import MANIFEST_FILENAME


def _version_key(version: str) -> tuple:
    core = version.split('.')[:3]
    numbers = tuple(int(part) if part.isdigit() else 0 for part in core) + (0,) * (3 - len(core))
    suffix = version[len('.'.join(core)):] if len(core) < len(version) else ''
    return numbers + (suffix,)


class StrategyPluginRegistry:
    """一个实例对应一个业务 SQLite 库；plugins_dir 为可选的持久化目录。"""

    def __init__(self, store: Any, plugins_dir: str | Path | None = None, clock: Callable[[], float] = time.time) -> None:
        self.store = store
        self.plugins_dir = Path(plugins_dir) if plugins_dir is not None else None
        if self.plugins_dir is not None:
            self.plugins_dir.mkdir(parents=True, exist_ok=True)
        self._clock = clock

    # ── 基础工具 ─────────────────────────────────────────────────────

    def _now_iso(self) -> str:
        return datetime.fromtimestamp(self._clock(), timezone.utc).isoformat()

    def _connection(self):
        return self.store._connect()

    def _audit(self, principal: str, action: str, package_id: str, version: str, body: dict) -> None:
        # 调用方必须已持有 store.transaction()；body 只含脱敏摘要，绝不含磁盘路径。
        self._connection().execute(
            "INSERT INTO strategy_plugin_audit(principal, action, package_id, version, body, created_at) "
            "VALUES(?, ?, ?, ?, ?, ?)",
            (principal, action, package_id, version, canonical(body), self._now_iso()),
        )

    def _row_view(self, row: Any) -> dict:
        manifest = json.loads(row['manifest_json'])
        return {
            'package_id': row['package_id'],
            'version': row['version'],
            'tier': row['tier'],
            'trust_level': row['trust_level'],
            'checksum_sha256': row['checksum_sha256'],
            'signature': row['signature'],
            'status': row['status'],
            'installed_at': row['installed_at'],
            'installed_by_principal': row['installed_by_principal'],
            'updated_at': row['updated_at'],
            'revision': int(row['revision']),
            'builtin': False,
            'display_name': manifest.get('display_name'),
            'summary': manifest.get('summary'),
            'author': manifest.get('author'),
            'license': manifest.get('license'),
            'risk_tags': manifest.get('risk_tags') or [],
            'data_requirements': manifest.get('data_requirements') or {},
            'universe_mode': manifest.get('universe_mode'),
            'supported_asset_classes': manifest.get('supported_asset_classes') or [],
            'params_schema': manifest.get('params_schema') or {},
        }

    def _builtin_view(self, package_id: str) -> dict:
        manifest = get_builtin_manifest(package_id)
        return {
            'package_id': package_id,
            'version': manifest['version'],
            'tier': manifest['tier'],
            'trust_level': 'builtin',
            'checksum_sha256': manifest['checksum_sha256'],
            'signature': None,
            'status': 'installed',
            'installed_at': None,
            'installed_by_principal': None,
            'updated_at': None,
            'revision': 1,
            'builtin': True,
            'display_name': manifest['display_name'],
            'summary': manifest['summary'],
            'author': manifest['author'],
            'license': manifest['license'],
            'risk_tags': manifest.get('risk_tags') or [],
            'data_requirements': manifest.get('data_requirements') or {},
            'universe_mode': manifest.get('universe_mode'),
            'supported_asset_classes': manifest.get('supported_asset_classes') or [],
            'params_schema': manifest.get('params_schema') or {},
        }

    # ── 查询 ─────────────────────────────────────────────────────────

    def list_plugins(self, principal: str, include_uninstalled: bool = False) -> list[dict]:
        items = [self._builtin_view(package_id) for package_id in sorted(BUILTIN_MANIFESTS)]
        sql = "SELECT * FROM strategy_plugins WHERE principal = ?"
        params: list[Any] = [principal]
        if not include_uninstalled:
            sql += " AND status != 'uninstalled'"
        sql += " ORDER BY package_id, version"
        for row in self._connection().execute(sql, params).fetchall():
            items.append(self._row_view(row))
        items.sort(key=lambda item: (item['package_id'], _version_key(item['version'])))
        return items

    def get_plugin(self, principal: str, package_id: str, version: str | None = None) -> dict | None:
        sql = "SELECT * FROM strategy_plugins WHERE principal = ? AND package_id = ? AND status != 'uninstalled'"
        params: list[Any] = [principal, package_id]
        if version is not None:
            sql += " AND version = ?"
            params.append(version)
        rows = self._connection().execute(sql + " ORDER BY version", params).fetchall()
        if rows:
            if version is None:
                rows = sorted(rows, key=lambda row: _version_key(row['version']))
            return self._row_view(rows[-1])
        if package_id in BUILTIN_MANIFESTS:
            builtin = self._builtin_view(package_id)
            if version is None or builtin['version'] == version:
                return builtin
        return None

    def get_manifest(
        self,
        principal: str,
        package_id: str,
        version: str | None = None,
        *,
        include_uninstalled: bool = False,
    ) -> dict | None:
        sql = "SELECT version, manifest_json FROM strategy_plugins WHERE principal = ? AND package_id = ?"
        params: list[Any] = [principal, package_id]
        if not include_uninstalled:
            sql += " AND status != 'uninstalled'"
        if version is not None:
            sql += " AND version = ?"
            params.append(version)
        rows = self._connection().execute(sql + " ORDER BY version", params).fetchall()
        if rows:
            if version is None:
                rows = sorted(rows, key=lambda row: _version_key(row['version']))
            return json.loads(rows[-1]['manifest_json'])
        if package_id in BUILTIN_MANIFESTS:
            builtin = get_builtin_manifest(package_id)
            if version is None or builtin['version'] == version:
                return builtin
        return None

    # ── 安装 ─────────────────────────────────────────────────────────

    def _assert_no_conflict(self, principal: str, manifest: dict) -> None:
        package_id = manifest['package_id']
        version = manifest['version']
        if package_id.startswith('builtin.'):
            raise PluginConflictError(f'builtin 命名空间为官方内置包保留，不能安装 {package_id}')
        row = self._connection().execute(
            "SELECT status, checksum_sha256 FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
            (principal, package_id, version),
        ).fetchone()
        if row is None:
            return
        if row['status'] != 'uninstalled':
            raise PluginConflictError(f'策略包 {package_id}@{version} 已存在，不能重复安装')
        if row['checksum_sha256'] != manifest['checksum_sha256']:
            raise PluginConflictError('同一版本号对应不同包内容；版本号必须与内容一一对应')

    def preview_install_zip(self, principal: str, zip_bytes: bytes, trust_level: str = 'local_manual') -> dict:
        parsed = parse_hhstrat_zip(zip_bytes)
        TierAuditPipeline().audit(parsed.manifest)
        self._assert_no_conflict(principal, parsed.manifest)
        return build_install_preview(parsed.manifest, trust_level)

    def commit_install_zip(self, principal: str, zip_bytes: bytes, trust_level: str = 'local_manual') -> dict:
        if trust_level not in VALID_TRUST_LEVELS:
            raise ParamsInvalidError(f'未知信任级别：{trust_level}')
        parsed = parse_hhstrat_zip(zip_bytes)
        TierAuditPipeline().audit(parsed.manifest)
        manifest = parsed.manifest
        now = self._now_iso()
        with self.store.transaction():
            self._assert_no_conflict(principal, manifest)
            if self.plugins_dir is not None:
                self._write_manifest_file(self.plugins_dir / manifest['package_id'] / manifest['version'], manifest)
            existing = self._connection().execute(
                "SELECT status FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
                (principal, manifest['package_id'], manifest['version']),
            ).fetchone()
            body = {
                'package_id': manifest['package_id'],
                'version': manifest['version'],
                'tier': manifest['tier'],
                'trust_level': trust_level,
                'checksum_sha256': parsed.checksum_sha256,
                'entries': len(parsed.files),
            }
            if existing is not None and existing['status'] == 'uninstalled':
                # 重装此前卸载（且已无引用/已清理）的同一内容版本。
                self._connection().execute(
                    "UPDATE strategy_plugins SET status = 'installed', trust_level = ?, checksum_sha256 = ?, "
                    "signature = ?, manifest_json = ?, installed_at = ?, installed_by_principal = ?, "
                    "updated_at = ?, revision = revision + 1 WHERE principal = ? AND package_id = ? AND version = ?",
                    (trust_level, parsed.checksum_sha256, manifest.get('signature'),
                     canonical(manifest), now, principal, now, principal,
                     manifest['package_id'], manifest['version']),
                )
            else:
                self._connection().execute(
                    "INSERT INTO strategy_plugins(principal, package_id, version, tier, trust_level, "
                    "checksum_sha256, signature, manifest_json, status, installed_at, installed_by_principal, "
                    "updated_at, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 'installed', ?, ?, ?, 1)",
                    (principal, manifest['package_id'], manifest['version'], manifest['tier'], trust_level,
                     parsed.checksum_sha256, manifest.get('signature'), canonical(manifest), now, principal, now),
                )
            self._audit(principal, 'install', manifest['package_id'], manifest['version'], body)
        return self.get_plugin(principal, manifest['package_id'], manifest['version'])

    def _write_manifest_file(self, target_dir: Path, manifest: dict) -> None:
        target_dir.mkdir(parents=True, exist_ok=True)
        descriptor, temp_path = tempfile.mkstemp(prefix='.manifest-', suffix='.tmp', dir=target_dir)
        try:
            data = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True).encode('utf-8') + b'\n'
            with os.fdopen(descriptor, 'wb') as handle:
                handle.write(data)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(temp_path, 0o600)
            os.replace(temp_path, target_dir / MANIFEST_FILENAME)
        except BaseException:
            try:
                os.unlink(temp_path)
            except OSError:
                pass
            raise

    # ── 启停与卸载 ───────────────────────────────────────────────────

    def set_status(self, principal: str, package_id: str, version: str, status: str) -> dict:
        if status not in ('installed', 'disabled'):
            raise ParamsInvalidError('status 仅支持 installed 或 disabled')
        if package_id in BUILTIN_MANIFESTS:
            raise PluginConflictError('内置策略包不能启用或停用')
        with self.store.transaction():
            row = self._connection().execute(
                "SELECT * FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
                (principal, package_id, version),
            ).fetchone()
            if row is None:
                raise StrategyPluginError(f'策略包未安装：{package_id}@{version}')
            if row['status'] not in ('installed', 'disabled'):
                raise PluginConflictError(f'当前状态（{row["status"]}）不允许直接启停，请重新安装')
            if row['status'] == status:
                return self._row_view(row)
            now = self._now_iso()
            self._connection().execute(
                "UPDATE strategy_plugins SET status = ?, updated_at = ?, revision = revision + 1 "
                "WHERE principal = ? AND package_id = ? AND version = ?",
                (status, now, principal, package_id, version),
            )
            self._audit(principal, 'status_change', package_id, version, {'from': row['status'], 'to': status})
            updated = self._connection().execute(
                "SELECT * FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
                (principal, package_id, version),
            ).fetchone()
        return self._row_view(updated)

    def _strategy_references(self, principal: str, package_id: str, version: str) -> bool:
        rows = self._connection().execute(
            "SELECT document FROM strategy_documents WHERE principal = ? AND collection = 'strategies'",
            (principal,),
        ).fetchall()
        for row in rows:
            try:
                document = json.loads(row['document'])
            except (json.JSONDecodeError, TypeError):
                continue
            if not isinstance(document, dict):
                continue
            ref = document.get('plugin_ref')
            if isinstance(ref, dict) and ref.get('package_id') == package_id and ref.get('version') == version:
                return True
            if document.get('plugin_package_id') == package_id and document.get('plugin_version') == version:
                return True
        return False

    def uninstall(self, principal: str, package_id: str, version: str, referenced_by_strategies: bool = False) -> dict:
        if package_id in BUILTIN_MANIFESTS:
            raise PluginConflictError('内置策略包不能卸载')
        with self.store.transaction():
            row = self._connection().execute(
                "SELECT * FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
                (principal, package_id, version),
            ).fetchone()
            if row is None:
                raise StrategyPluginError(f'策略包未安装：{package_id}@{version}')
            referenced = referenced_by_strategies or self._strategy_references(principal, package_id, version)
            if row['status'] != 'uninstalled':
                now = self._now_iso()
                self._connection().execute(
                    "UPDATE strategy_plugins SET status = 'uninstalled', updated_at = ?, revision = revision + 1 "
                    "WHERE principal = ? AND package_id = ? AND version = ?",
                    (now, principal, package_id, version),
                )
                self._audit(principal, 'uninstall', package_id, version, {
                    'referenced_by_strategies': bool(referenced),
                    'checksum_sha256': row['checksum_sha256'],
                })
        files_removed = False
        preserved = bool(referenced)
        if not referenced and self.plugins_dir is not None:
            version_dir = self.plugins_dir / package_id / version
            if version_dir.is_dir() and version_dir.resolve().is_relative_to(self.plugins_dir.resolve()):
                shutil.rmtree(version_dir)
                files_removed = True
                parent = version_dir.parent
                try:
                    parent.rmdir()
                except OSError:
                    pass
        return {
            'package_id': package_id,
            'version': version,
            'status': 'uninstalled',
            'files_removed': files_removed,
            'preserved_for_references': preserved,
        }

    # ── 导出 ─────────────────────────────────────────────────────────

    def export_plugin_zip(self, principal: str, package_id: str, version: str | None = None) -> bytes:
        plugin = self.get_plugin(principal, package_id, version)
        if plugin is None:
            raise StrategyPluginError(f'策略包不存在：{package_id}' + (f'@{version}' if version else ''))
        if plugin['builtin']:
            manifest = get_builtin_manifest(package_id)
        else:
            row = self._connection().execute(
                "SELECT manifest_json FROM strategy_plugins WHERE principal = ? AND package_id = ? AND version = ?",
                (principal, package_id, plugin['version']),
            ).fetchone()
            if row is None:  # pragma: no cover - get_plugin 已验证存在
                raise StrategyPluginError(f'策略包不存在：{package_id}@{plugin["version"]}')
            manifest = json.loads(row['manifest_json'])
        buffer = io.BytesIO()
        info = zipfile.ZipInfo(MANIFEST_FILENAME, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o100600 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(info, json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True).encode('utf-8'))
        return buffer.getvalue()